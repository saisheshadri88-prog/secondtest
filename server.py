import argparse
import getpass
import hashlib
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import date, timedelta
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

ROOT = Path(__file__).resolve().parent
DB = Path(os.environ.get("HARBOR_DB", ROOT / "data" / "harbor.sqlite3"))
STAGES = ["Sourced", "Outreach", "Screening", "Submitted", "Interview", "Placed", "Archived"]
LIMIT = 8 * 1024 * 1024
SESSION = 8 * 3600
REPORT_COUNTS = (
    "imported", "assigned", "considered", "eliminated", "outreach_mail",
    "outreach_linkedin", "outreach_whatsapp", "handoffs", "new_mail",
    "linkedin_connections", "calendly_attended", "calendly_rescheduled",
)


def connect():
    db = sqlite3.connect(DB)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    return db


def password_hash(password, salt):
    return hashlib.scrypt(password.encode(), salt=salt, n=32768, r=8, p=1, maxmem=64 * 1024**2)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def initialize():
    DB.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect()) as db, db:
        db.executescript("""
        CREATE TABLE IF NOT EXISTS users (username TEXT PRIMARY KEY, salt BLOB, password BLOB);
        CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, username TEXT REFERENCES users, expires INTEGER);
        CREATE TABLE IF NOT EXISTS login_attempts (address TEXT, attempted INTEGER);
        CREATE TABLE IF NOT EXISTS daily_reports (
          username TEXT REFERENCES users NOT NULL, report_date TEXT NOT NULL, payload TEXT NOT NULL,
          PRIMARY KEY (username, report_date)
        );
        CREATE TABLE IF NOT EXISTS candidates (
          id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT, email TEXT, phone TEXT, linkedin TEXT,
          location TEXT, skills TEXT, stage TEXT, follow_date TEXT, next_action TEXT, notes TEXT,
          resume_name TEXT, resume BLOB
        );
        """)


def seed(db):
    people = [
        ("Maya Chen", "Senior Java Engineer", "Austin, TX", "Java, Spring Boot, AWS", 0, 2, "Confirm availability"),
        ("Ethan Brooks", "Data Engineer", "Raleigh, NC", "Python, Spark, Snowflake", 0, None, "Review resume"),
        ("Priya Rao", "Cloud Architect", "Dallas, TX", "Azure, Terraform, Kubernetes", 0, 5, "Review cloud certifications"),
        ("Jordan Ellis", "DevOps Engineer", "Denver, CO", "AWS, Kubernetes, CI/CD", 1, -1, "Follow up on introduction"),
        ("Nina Patel", "Business Analyst", "Chicago, IL", "SQL, Jira, Agile", 1, 3, "Send role overview"),
        ("Leo Rivera", "Full Stack Developer", "Phoenix, AZ", "React, Node.js, PostgreSQL", 2, 0, "Conduct technical screen"),
        ("Amara Okafor", "QA Automation Engineer", "Atlanta, GA", "Playwright, JavaScript, API testing", 2, 4, "Collect screening feedback"),
        ("Owen Park", "Security Engineer", "Seattle, WA", "IAM, SIEM, AWS", 3, 1, "Check client feedback"),
        ("Sofia Martinez", "Product Owner", "Tampa, FL", "Scrum, Roadmaps, Analytics", 4, 6, "Confirm interview panel"),
        ("Alex Morgan", "Database Engineer", "Boston, MA", "PostgreSQL, SQL Server", 5, None, ""),
    ]
    for i, (name, role, location, skills, stage, offset, action) in enumerate(people, 100):
        email = name.lower().replace(" ", ".") + "@example.com"
        due = (date.today() + timedelta(days=offset)).isoformat() if offset is not None else ""
        db.execute("""INSERT INTO candidates
          (name,role,email,phone,linkedin,location,skills,stage,follow_date,next_action,notes)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)""", (name, role, email, f"+1 202-555-0{i}", "", location,
                                               skills, STAGES[stage], due, action, ""))


FIELDS = ("name", "role", "email", "phone", "linkedin", "location", "skills", "stage", "follow_date",
          "next_action", "notes")
SELECT = "SELECT id," + ",".join(FIELDS) + ",resume_name FROM candidates ORDER BY follow_date='', follow_date, id DESC"


class RequestError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


class Handler(BaseHTTPRequestHandler):
    def send(self, status, body, mime, headers=()):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
        for key, value in headers:
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def reply(self, data, status=200, headers=()):
        self.send(status, json.dumps(data).encode(), "application/json", headers)

    def body(self, limit, expected_type):
        if self.headers.get_content_type() != expected_type:
            raise RequestError(415, "Unsupported content type.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise RequestError(400, "Invalid content length.")
        if not 0 < length <= limit:
            raise RequestError(413, "Request is empty or too large.")
        return self.rfile.read(length)

    def json_body(self):
        data = json.loads(self.body(65536, "application/json"))
        if not isinstance(data, dict):
            raise RequestError(400, "Expected an object.")
        return data

    def token(self):
        cookies = SimpleCookie(self.headers.get("Cookie", ""))
        return cookies["harbor_session"].value if "harbor_session" in cookies else ""

    def cookie(self, token, age):
        secure = "; Secure" if os.environ.get("HARBOR_HTTPS") == "1" else ""
        return ("Set-Cookie", f"harbor_session={token}; Max-Age={age}; Path=/; HttpOnly; SameSite=Strict{secure}")

    def dispatch(self):
        try:
            path = urlsplit(self.path).path
            if self.command == "GET" and path in ("/", "/app.js", "/style.css"):
                filename, mime = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
                                  "/style.css": ("style.css", "text/css")}[path]
                return self.send(200, (ROOT / filename).read_bytes(), mime + "; charset=utf-8")
            if self.command != "GET":
                scheme = "https" if os.environ.get("HARBOR_HTTPS") == "1" else "http"
                origin = self.headers.get("Origin")
                expected = os.environ.get("HARBOR_ORIGIN", f"{scheme}://{self.headers.get('Host')}")
                if origin != expected or self.headers.get("X-Harbor-Request") != "1":
                    raise RequestError(403, "Request origin rejected.")
            with closing(connect()) as db:
                self.route(db, path)
        except RequestError as error:
            self.reply({"error": error.message}, error.status)
        except (ValueError, UnicodeError):
            self.reply({"error": "Invalid request data."}, 400)

    def login(self, db):
        data = self.json_body()
        username, password = data.get("username"), data.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or len(password) > 512:
            raise RequestError(400, "Invalid credentials.")
        now = int(time.time())
        address = self.client_address[0]
        with db:
            db.execute("DELETE FROM login_attempts WHERE attempted < ?", (now - 300,))
            attempts = db.execute("SELECT COUNT(*) FROM login_attempts WHERE address=?", (address,)).fetchone()[0]
            if attempts >= 8:
                raise RequestError(429, "Too many sign-in attempts. Wait five minutes and retry.")
            db.execute("INSERT INTO login_attempts VALUES (?,?)", (address, now))
        user = db.execute("SELECT * FROM users WHERE username=?", (username.strip().lower(),)).fetchone()
        actual = password_hash(password, user["salt"] if user else bytes(16))
        if user is None or not secrets.compare_digest(actual, user["password"]):
            raise RequestError(401, "Invalid username or password.")
        token = secrets.token_urlsafe(32)
        with db:
            db.execute("DELETE FROM login_attempts WHERE address=?", (address,))
            db.execute("DELETE FROM sessions WHERE expires <= ? OR token=?", (now, digest(self.token())))
            db.execute("INSERT INTO sessions VALUES (?,?,?)", (digest(token), user["username"], now + SESSION))
        self.reply({"username": user["username"]}, headers=[self.cookie(token, SESSION)])

    def route(self, db, path):
        method = self.command
        if method == "POST" and path == "/api/login":
            return self.login(db)
        token = digest(self.token())
        user = db.execute("SELECT username FROM sessions WHERE token=? AND expires>?", (token, time.time())).fetchone()
        if user is None:
            raise RequestError(401, "Sign in to continue.")
        if method == "POST" and path == "/api/logout":
            with db:
                db.execute("DELETE FROM sessions WHERE token=?", (token,))
            return self.reply({}, headers=[self.cookie("", 0)])
        if method == "GET" and path == "/api/candidates":
            return self.reply({"username": user["username"], "stages": STAGES,
                               "candidates": [dict(row) for row in db.execute(SELECT)]})
        daily = re.fullmatch(r"/api/daily-reports/(\d{4}-\d{2}-\d{2})", path)
        if daily and method in ("GET", "PUT"):
            return self.daily_report(db, user["username"], date.fromisoformat(daily[1]).isoformat())
        if method == "POST" and path == "/api/candidates":
            data = self.candidate_fields(self.json_body())
            with db:
                cursor = db.execute(f"INSERT INTO candidates ({','.join(FIELDS)}) VALUES ({','.join('?' for _ in FIELDS)})",
                                    tuple(data[field] for field in FIELDS))
            return self.reply({"id": cursor.lastrowid}, 201)
        match = re.fullmatch(r"/api/candidates/([1-9][0-9]{0,17})(/resume)?", path)
        if not match:
            raise RequestError(404, "Page not found.")
        candidate_id = int(match[1])
        if match[2]:
            return self.resume(db, candidate_id)
        if method == "PATCH":
            data = self.candidate_fields(self.json_body(), partial=True)
            with db:
                cursor = db.execute(f"UPDATE candidates SET {','.join(field+'=?' for field in data)} WHERE id=?",
                                    (*data.values(), candidate_id))
                if not cursor.rowcount:
                    raise RequestError(404, "Candidate not found.")
            return self.reply({"id": candidate_id})
        raise RequestError(405, "Method unsupported.")

    def daily_report(self, db, username, report_date):
        if self.command == "GET":
            row = db.execute("SELECT payload FROM daily_reports WHERE username=? AND report_date=?",
                             (username, report_date)).fetchone()
            return self.reply({"report": json.loads(row["payload"]) if row else None})
        data = self.json_body()
        counts = {field: data.get(field, 0) for field in REPORT_COUNTS}
        if any(type(value) is not int or not 0 <= value <= 999999 for value in counts.values()):
            raise RequestError(400, "Enter whole counts between 0 and 999,999.")
        if counts["considered"] + counts["eliminated"] > counts["assigned"]:
            raise RequestError(400, "Verified contacts cannot exceed assigned contacts.")
        feedback = data.get("feedback", "")
        if not isinstance(feedback, str) or len(feedback) > 4000:
            raise RequestError(400, "Feedback must be 4,000 characters or fewer.")
        report = {**counts, "feedback": feedback.strip()}
        with db:
            db.execute("""INSERT INTO daily_reports VALUES (?,?,?)
                       ON CONFLICT(username, report_date) DO UPDATE SET payload=excluded.payload""",
                       (username, report_date, json.dumps(report)))
        return self.reply({"report": report})

    @staticmethod
    def candidate_fields(data, partial=False):
        values = {}
        for field in FIELDS:
            if partial and field not in data:
                continue
            value = data.get(field, STAGES[0] if field == "stage" else "")
            if not isinstance(value, str) or len(value) > (4000 if field == "notes" else 300):
                raise RequestError(400, f"Invalid {field.replace('_', ' ')}.")
            values[field] = value.strip()
        if not values or values.get("name") == "":
            raise RequestError(400, "Candidate name is required.")
        if "stage" in values and values["stage"] not in STAGES:
            raise RequestError(400, "Unknown stage.")
        if values.get("email") and not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", values["email"]):
            raise RequestError(400, "Enter a valid email address.")
        if values.get("linkedin"):
            url = urlsplit(values["linkedin"])
            if (url.scheme != "https" or not url.hostname or
                not (url.hostname == "linkedin.com" or url.hostname.endswith(".linkedin.com")) or
                url.username is not None or not url.path.strip("/")):
                raise RequestError(400, "Enter a full HTTPS LinkedIn profile URL.")
        if values.get("follow_date"):
            values["follow_date"] = date.fromisoformat(values["follow_date"]).isoformat()
        return values

    def resume(self, db, candidate_id):
        if self.command == "PUT":
            name = self.headers.get("X-Resume-Name", "")
            name = unquote(name).replace("\\", "/").rsplit("/", 1)[-1]
            data = self.body(LIMIT, "application/octet-stream")
            extension = Path(name).suffix.lower()
            if len(name) > 180 or not (extension == ".pdf" and data.startswith(b"%PDF-") or
                                      extension == ".docx" and data.startswith(b"PK\x03\x04")):
                raise RequestError(400, "Upload a PDF or DOCX resume up to 8 MB.")
            with db:
                cursor = db.execute("UPDATE candidates SET resume_name=?,resume=? WHERE id=?", (name, data, candidate_id))
                if not cursor.rowcount:
                    raise RequestError(404, "Candidate not found.")
            return self.reply({"resume_name": name})
        if self.command == "GET":
            row = db.execute("SELECT resume_name,resume FROM candidates WHERE id=?", (candidate_id,)).fetchone()
            if not row or row["resume"] is None:
                raise RequestError(404, "Resume not found.")
            return self.send(200, row["resume"], "application/octet-stream",
                             [("Content-Disposition", "attachment; filename*=UTF-8''" + quote(row["resume_name"], safe=""))])
        raise RequestError(405, "Method unsupported.")

    do_GET = do_POST = do_PATCH = do_PUT = dispatch


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--init", metavar="USERNAME", help="create a workspace account")
    parser.add_argument("--sample", action="store_true", help="add sample records during first setup")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    initialize()
    if args.init:
        username = args.init.strip().lower()
        if not re.fullmatch(r"[a-z0-9_.-]{3,64}", username):
            parser.error("Use 3–64 letters, digits, dots, hyphens or underscores for the username.")
        password = getpass.getpass("New password (12 or more characters): ")
        if not 12 <= len(password) <= 512 or password != getpass.getpass("Confirm password: "):
            parser.error("Passwords must match and contain 12–512 characters.")
        salt = secrets.token_bytes(16)
        with closing(connect()) as db, db:
            if db.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
                parser.error("That username already exists.")
            db.execute("INSERT INTO users VALUES (?,?,?)", (username, salt, password_hash(password, salt)))
            if args.sample and not db.execute("SELECT 1 FROM candidates LIMIT 1").fetchone():
                seed(db)
        print(f"Created account {username}. Run python server.py to start Harbor.")
        return
    if args.sample:
        parser.error("--sample requires --init.")
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"Harbor is running at http://127.0.0.1:{args.port}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
