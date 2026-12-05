PH BCP Site Tracker — no-Node.js edition

Run without XAMPP
1. Open index.html in a modern browser.
2. No Node.js, npm, build step, or web server is required.
3. This mode saves site records in this browser only.

Connect through XAMPP and MySQL
1. Copy the contents of this folder into C:\xampp\htdocs\bcp-tracker\.
2. Start Apache and MySQL from the XAMPP Control Panel.
3. In phpMyAdmin, import api\schema.sql. It creates the bcp_tracker database
   and the sites, account, and monitoring tables.
4. Open http://localhost/bcp-tracker/ in your browser.
5. Choose Create account to register an individual username and password. Use at
   least 12 characters; only the password hash is stored. Other devices can sign up
   if they can reach this XAMPP server on your local network.
6. Sign in with your account. The dashboard seeds MySQL with the 48 baseline sites.
   Later edits are saved in MySQL and shared by browsers using this URL.

XAMPP connection settings are in api\config.php. The defaults are MySQL at
127.0.0.1:3306, database bcp_tracker, username root, and a blank password.
Update those values if your MySQL account uses a password or another port.
The PHP PDO MySQL extension must be enabled in XAMPP.
The XAMPP-served dashboard and site API require an account. Opening
index.html directly uses browser storage and does not provide authentication.
This app is intended for trusted local networks; do not expose it to the public internet.

Features
- Overview charts and summary metrics
- Search, cluster, status, track, month, and year filters
- Select a year to show records and calendar events from that year
- BCP statuses: Completed, In Progress, Not Started, and Not Ready
- Site cards and sortable directory table
- Calendar, status board, and timeline views
- Add failover schedules on any date in the selected year for unscheduled site tracks
- Add a new site/BCP record from any calendar date; its year, track, status, CRQ, and notes update the site directory, readiness metrics, status board, and timeline
- Calendar record status Planned maps to Not Started; the unselected BCP track starts as Not Started
- Site detail editing with MySQL storage in XAMPP or local browser storage
- CSV import and export
- Light/dark theme and cross-tab synchronization

Spreadsheet import
This dependency-free edition imports CSV files. If you have an Excel workbook,
download the Bulk Import Template, fill one new site per row, and save it as CSV
before importing. Do not import the untouched template; it contains headers
only. The template includes a Year column; enter a four-digit year
and use that same year in each Network_Date or Server_Date. Dates can use
YYYY-MM-DD or Excel date display values such as 02-Jan-27. Blank or N/A status
cells default to Not Started. Older CSV files without Year remain supported,
with the year inferred from their dates. After a single-year import, the
dashboard automatically selects that year; for files with multiple years, use
the Year filter to find each group.
Required columns are Cluster, Site, and at least one of Network_Date or
Server_Date. Valid clusters are Noel, Bel, VisMin,
and AJ. Valid statuses are Completed, In Progress, Not Started, and Not Ready;
blank statuses default to Not Started. Imports append new sites and reject
duplicate site names within a cluster. Use Export CSV to keep a separate copy
of your data.
