# Harbor Staffing

A local US IT recruiting CRM with a searchable candidate database, Kanban pipeline, follow-up queue, and stage reports. It uses Python's standard library and SQLite. Candidate details and resumes live in the same database.

## Run it

1. Install Python 3.11 or newer and open a terminal in the `harbor-staffing` folder.
2. Create an account and optionally load ten fictional candidates. The command prompts for a password of at least 12 characters.

   ```powershell
   python server.py --init recruiter --sample
   ```

   Omit `--sample` to start with an empty candidate database.
3. Start the server.

   ```powershell
   python server.py
   ```

4. Open [Harbor Staffing](http://127.0.0.1:8000) and sign in with the credentials you created. Stop the server with Ctrl+C. If port 8000 is busy, run `python server.py --port 8080` and open [port 8080](http://127.0.0.1:8080).

## Work with candidates

- **Overview** shows candidate totals, the next scheduled actions, and a snapshot of the pipeline.
- **Candidates** searches across names, target roles, skills, locations, email addresses, phone numbers, and LinkedIn URLs. Open a candidate to edit fields, access contact links, or upload or replace a PDF or DOCX resume up to 8 MB.
- **Pipeline** opens in Stage view. Select a stage to see its candidates, next actions, and due dates. Use the stage menu to move a candidate, or switch to Kanban board to drag candidates between lanes.
- **Follow-ups** lists active candidates with due, upcoming, and undated filters. Open a candidate to update the date and next action. The queue uses the browser's local date.
- **Reports** shows current candidate counts by stage and exports those counts to CSV.
- **Daily Report** records contact assignments and verification, outreach by channel, handoffs, mail, LinkedIn connections, Calendly outcomes, and feedback. Verified is considered plus eliminated. Remaining is assigned minus verified. Each account can save one report per date and reopen it by selecting that date.

## Storage and access

The server listens on loopback for local use. SQLite stores data at `data/harbor.sqlite3` by default. Stop the server before copying the database file for a backup, and protect backups with the same file permissions as the working database. Set `HARBOR_DB` to an absolute path to use a different database.

Passwords use salted scrypt hashes. Sessions expire after eight hours and use HttpOnly, SameSite cookies. Sign-in attempts are rate-limited, writes require a same-origin request, and candidate records and resume downloads require sign-in.

Additional accounts created with `--init` share access to the same workspace. The local database is readable by anyone with operating-system access to the file. For real candidate data, use an access-controlled device and encrypted storage. Internet-facing operation would require a production server and HTTPS configuration. The starter has no integration with MTAS, LinkedIn, or email services. Contact links open the user's configured apps or browser.
