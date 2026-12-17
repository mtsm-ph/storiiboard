---
paths:
  - "src/features/schedule/**"
  - "src/features/checks/**"
  - "src/core/model/shootDay*.ts"
  - "src/core/model/schedule*.ts"
  - "src/core/model/availability*.ts"
  - "src/core/model/dayPeople.test.ts"
  - "src/core/ops/dayEdits.ts"
  - "src/core/checks/**"
  - "src/features/people/**"
  - "src/app/weekStart*.ts"
  - "src/app/shell/docking/layoutStore*.ts"
  - "e2e/shootDays.spec.ts"
  - "e2e/calendar.spec.ts"
  - "e2e/checks.spec.ts"
  - "e2e/availability.spec.ts"
---
# Schedule

- Shoot days (3.7): the Shoot days tile in Production. A day has a date, call and wrap; "Need to shoot" frames go into
  at most one day (`shoot_day_id`), a scene at a time or one by one; totals (frames, setups, hours at the project's
  minutes per setup) are worked out, and a day's number comes from its date. Each day has a Confirmed toggle per
  person (3.8), shown in the Calendar's schedule as "1 of 3 confirmed".
- Calendar (Phase 3): month and week views of shoot days and availability, plus a shoot schedule list. The week
  starts as this computer's region says, in every language, or as Settings → App sets it (3.17). Picking a day
  narrows the list; each day shows its scenes, its location's status and how many crew have confirmed.
- Calendar, Notifications and Trash are tiles any workspace can open. Calendar is in the Production workspace's default
  layout; Notifications and Trash are in none. Project checks (7.4, src/features/checks) runs every check over the whole
  project from one function (`allChecks`, src/core/checks), in Production's default layout; Suggestions (7.2) is in none.
