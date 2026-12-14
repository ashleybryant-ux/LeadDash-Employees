# Course files

Each `.json` file here holds courses (with their modules) and SOPs. On every
deploy, `deploy/load-courses.ts --all` loads each file into the workspaces
named for it in `workspaces.json`, adding only what is missing: a course or
an SOP whose title is already in the workspace is left alone.

`workspaces.json` maps a file to workspace names:

    { "front-desk.json": ["Legacy Family Services"] }

This repository is public. Do not put a practice's own procedures, fees or
payer details in a file here unless the repository has been made private.
Never put client information in a course file.
