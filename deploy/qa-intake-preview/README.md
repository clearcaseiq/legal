# ClearCaseIQ intake preview (QA only)

This branch packages the static walkthrough at `/intake-preview/index.html`.
It layers the preview files over the verified `fb44edd8` web image and reuses
the exact candidate API image manifest. `/assess` remains the candidate's
existing intake. The preview has no application API, external resources,
form submissions, storage, notifications, payments, or routing.

The workflow on `qa-images/intake-preview` only publishes the images. Deploy
the full branch commit SHA with the existing **Deploy a specific tag**
workflow, selecting `qa`. Do not merge this branch or promote its image tag.
To remove the preview, redeploy
`fb44edd833f87aa9bcd4d13c5d2bdc241afe1db0` to `qa`.
