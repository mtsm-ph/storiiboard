---
paths:
  - "src/core/model/departmentStatus.ts"
  - "src/core/model/department.ts"
  - "src/core/model/sceneApprovals*.ts"
  - "src/core/ops/departmentStatusEdits.ts"
  - "src/features/storyboard/Department*.tsx"
  - "src/features/storyboard/SceneApproval*.tsx"
  - "src/features/storyboard/sceneApprovalEdit.ts"
  - "src/features/storyboard/departmentEdit.ts"
  - "src/features/storyboard/useMarkSeen.ts"
  - "src/features/department/**"
  - "src/features/people/**"
  - "e2e/departmentStatus.spec.ts"
  - "e2e/departmentWorkspaces.spec.ts"
  - "e2e/perspectiveViews.spec.ts"
  - "src/core/storage/migrations/**"
  - "src/core/storage/migrate*.ts"
  - "e2e/people.spec.ts"
  - "e2e/team.spec.ts"
---
# Department status

- Department status: per frame, Priority, Seen (automatic), Working on it and Done for each department; Approved per
  scene (3.6b), only by the director or the DP, showing "Changed since approval" once what that department touches
  (3.15: picture, sketch, action, dialogue, shot size, lens and movement for every department; its own notes and
  ticks for it alone; 3.18: T-stop, support and height for camera and grip-electric, the scene's characters for every
  department) in the scene changes. An approval current before an upgrade stays current after it: neither a format
  upgrade nor a change to this rule may show "Changed since approval" (Kevin, Nov 9). Each scene heading on the board shows how many departments are approved
  and a dot with "changed" when any changed since (3.16). A department's name in the Inspector opens its workspace
  (3.6a). Perspective views (3.6c): the director, the DP and anyone with Full view (a switch per person in Cast and crew) see every department first;
  everyone else sees their own, the rest folded under Rest of crew. A focus view, not access control.
