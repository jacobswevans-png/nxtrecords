NXT RECORDS — PORTAL PREPARATION BUILD

WHAT IS INCLUDED
- Existing NXT Records public website, preserved.
- portal.html: responsive artist portal prototype.
- admin.html: responsive label-admin prototype.
- portal.js: demo-only release submission and approval workflow.
- portal.css: portal styling.

IMPORTANT LIMITATIONS
This is a FRONT-END PROTOTYPE only. It is not production-ready and must not be used for real artist personal data, contracts, unreleased master recordings or royalty information.
- Demo data is stored in the visitor's browser localStorage and does not sync between devices/users.
- Selected audio and artwork files are not uploaded to a server.
- There is no real user authentication or role-based access control.
- Admin actions are not secure; anyone who opens admin.html can approve/reject demo releases.
- Nothing is sent to ABACUOS or to streaming services.

NEXT PRODUCTION STEPS AFTER ABACUOS APPROVAL
1. Obtain ABACUOS API documentation, sandbox credentials, production credentials, supported upload flow, webhook documentation, rate limits, pricing and store coverage.
2. Choose a secure backend and database. Keep API secrets server-side only; never put them in browser JavaScript.
3. Implement real artist/admin authentication and role-based permissions.
4. Add private object storage for audio and artwork, signed upload URLs, file size/type checks and malware scanning.
5. Add release metadata validation, contributor/rights declarations and approval audit trail.
6. Implement the ABACUOS adapter on the server; submit only after label approval and a separate signed distribution agreement.
7. Receive webhooks and sync delivery statuses, UPC/ISRC, takedowns and royalty reports.
8. Complete privacy, security, data-retention and legal review before onboarding artists.

DEPLOYMENT
The files are static HTML/CSS/JS and can be served as static assets on Cloudflare. Upload the contents of this folder to the existing site's static asset deployment workflow. Keep the current public site files. Test /portal.html and /admin.html after deployment.

DEMO ACCESS
Artist portal: /portal.html
Label admin: /admin.html
Reset demo records using the button on the admin page.
