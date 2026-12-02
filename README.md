# UEE workshop checklist

Page: https://tadosolutions.github.io/uee-checklist/

The code only. Learner data lives in a Firebase Realtime Database that only the owner's Google account can read.

- `index.html`: the checklist (Workshop and Follow-up views), the update panel, and the update window (`?hub`) opened by the "Update checklist" bookmarklet.
- `build.js`: turns the stored crawls into what the page shows (shared by the page and Node).
- `crawlers/*.js`: code the update window hands to a signed-in SharePoint, AssessApp or aXcelerate tab to read that site.
