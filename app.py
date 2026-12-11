from urllib.parse import quote_plus
import os
import re
import sqlite3
from pathlib import Path
from flask import Flask, render_template, request, jsonify, session
from werkzeug.security import check_password_hash, generate_password_hash
from data import SCHOLARSHIPS, STATES, LEVELS

app = Flask(__name__)
app.secret_key = os.environ.get("SCHOLARMATCH_SECRET_KEY") or os.urandom(32)
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
)
DATABASE = Path(__file__).with_name("scholarmatch.db")


def get_db():
    db = sqlite3.connect(DATABASE)
    db.row_factory = sqlite3.Row
    return db


def init_db():
    with get_db() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS students (
                id INTEGER PRIMARY KEY,
                email TEXT NOT NULL UNIQUE,
                password_hash TEXT NOT NULL
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS tracked_scholarships (
                student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
                scholarship_id INTEGER NOT NULL,
                deadline TEXT,
                status TEXT NOT NULL DEFAULT 'Saved'
                    CHECK (status IN ('Saved', 'Applied')),
                PRIMARY KEY (student_id, scholarship_id)
            )
        """)


init_db()


def api_error(message, status=400):
    return jsonify(error=message), status


def current_student():
    return session.get("student_id")


def tracked_rows(student_id):
    with get_db() as db:
        rows = db.execute(
            "SELECT scholarship_id, deadline, status FROM tracked_scholarships WHERE student_id = ?",
            (student_id,),
        ).fetchall()
    return {row["scholarship_id"]: dict(row) for row in rows}


def tracked_payload(student_id):
    tracked = tracked_rows(student_id)
    return [
        {**scholarship, **tracked[scholarship["id"]]}
        for scholarship in SCHOLARSHIPS
        if scholarship["id"] in tracked
    ]

def evaluate(s, u):
    c = []
    def chk(ok, yes, no): c.append([bool(ok), yes if ok else no])
    chk(u["level"] in s["levels"], "Education level matches", "For " + ", ".join(LEVELS[x] for x in s["levels"]) + " only")
    if "ALL" not in s["cats"]:
        chk(u["category"] in s["cats"], "Category matches", "Only for " + "/".join(s["cats"]))
    if s["income"]:
        chk(u["income"] <= s["income"], f"Income within ₹{s['income']:,} limit", f"Income exceeds ₹{s['income']:,} limit")
    if s["min_pct"]:
        chk(u["pct"] >= s["min_pct"], f"Marks meet {s['min_pct']}% requirement", f"Needs at least {s['min_pct']}% marks")
    if s["gender"] != "ALL":
        chk(u["gender"] == s["gender"], "Gender criteria met", f"Only for {s['gender'].lower()} students")
    if s["state"] != "ALL":
        chk(u["state"] in s["state"].split("|"), "State domicile matches", "Only for " + s["state"].replace("|", ", "))
    for key, label in (("disability", "students with 40%+ disability"), ("minority", "minority community students"), ("defence", "wards of ex-servicemen")):
        if s[key]: chk(u[key], "Special criteria met", "Only for " + label)
    ok, n = sum(x[0] for x in c), len(c)
    status = "eligible" if ok == n else "almost" if n - ok == 1 else "not"
    link = "https://scholarships.gov.in" if s["nsp"] else "https://www.google.com/search?q=" + quote_plus(s["name"] + " official apply")
    return {**s, "checks": c, "score": round(100 * ok / n), "status": status, "link": link}

@app.route("/")
def index():
    return render_template("index.html", levels=LEVELS, states=STATES, total=len(SCHOLARSHIPS))

@app.route("/api/scholarships")
def all_scholarships():
    return jsonify(SCHOLARSHIPS)

@app.route("/api/check", methods=["POST"])
def check():
    d = request.get_json(force=True)
    num = lambda k: float(d.get(k) or 0)
    u = dict(level=d.get("level"), category=d.get("category"), gender=d.get("gender"), state=d.get("state"),
             income=num("income"), pct=num("pct"), disability=bool(d.get("disability")),
             minority=bool(d.get("minority")), defence=bool(d.get("defence")))
    res = sorted((evaluate(s, u) for s in SCHOLARSHIPS), key=lambda r: (-r["score"], r["name"]))
    return jsonify(results=res)


@app.get("/api/session")
def get_session():
    student_id = current_student()
    if student_id is None:
        return jsonify(student=None, saved=[])
    with get_db() as db:
        student = db.execute("SELECT email FROM students WHERE id = ?", (student_id,)).fetchone()
    if student is None:
        session.clear()
        return jsonify(student=None, saved=[])
    return jsonify(student={"email": student["email"]}, saved=tracked_payload(student_id))


@app.post("/api/register")
def register():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        return api_error("Enter a valid email address.")
    if len(password) < 8:
        return api_error("Password must be at least 8 characters.")
    try:
        with get_db() as db:
            cursor = db.execute(
                "INSERT INTO students (email, password_hash) VALUES (?, ?)",
                (email, generate_password_hash(password)),
            )
            student_id = cursor.lastrowid
    except sqlite3.IntegrityError:
        return api_error("An account with that email already exists.", 409)
    session.clear()
    session["student_id"] = student_id
    return jsonify(student={"email": email}, saved=[])


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email", "")).strip().lower()
    password = str(data.get("password", ""))
    with get_db() as db:
        student = db.execute(
            "SELECT id, email, password_hash FROM students WHERE email = ?", (email,)
        ).fetchone()
    if student is None or not check_password_hash(student["password_hash"], password):
        return api_error("Email or password is incorrect.", 401)
    session.clear()
    session["student_id"] = student["id"]
    return jsonify(student={"email": student["email"]}, saved=tracked_payload(student["id"]))


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.post("/api/saved")
def save_scholarship():
    student_id = current_student()
    if student_id is None:
        return api_error("Log in to save scholarships.", 401)
    data = request.get_json(silent=True) or {}
    try:
        scholarship_id = int(data.get("id"))
    except (TypeError, ValueError):
        return api_error("Invalid scholarship.")
    if not any(item["id"] == scholarship_id for item in SCHOLARSHIPS):
        return api_error("Scholarship not found.", 404)
    deadline = data.get("deadline") or None
    status = data.get("status", "Saved")
    if deadline and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(deadline)):
        return api_error("Enter a valid deadline.")
    if status not in ("Saved", "Applied"):
        return api_error("Choose Saved or Applied.")
    with get_db() as db:
        db.execute(
            """INSERT INTO tracked_scholarships (student_id, scholarship_id, deadline, status)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(student_id, scholarship_id)
               DO UPDATE SET deadline = excluded.deadline, status = excluded.status""",
            (student_id, scholarship_id, deadline, status),
        )
    return jsonify(saved=tracked_payload(student_id))


@app.delete("/api/saved/<int:scholarship_id>")
def remove_saved_scholarship(scholarship_id):
    student_id = current_student()
    if student_id is None:
        return api_error("Log in to manage saved scholarships.", 401)
    with get_db() as db:
        db.execute(
            "DELETE FROM tracked_scholarships WHERE student_id = ? AND scholarship_id = ?",
            (student_id, scholarship_id),
        )
    return jsonify(saved=tracked_payload(student_id))


if __name__ == "__main__":
    app.run(debug=True)
