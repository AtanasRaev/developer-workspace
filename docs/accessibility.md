# Accessibility

## Browser checks (Implemented, v0.8)

CI runs axe-core 4.14.1 in Playwright Chromium against the production build and synthetic data. The scan uses the WCAG A and AA rules through WCAG 2.2 that axe can test. The tests also check the page heading, main landmark, skip link, keyboard focus, and focus order on main forms.

The suite covers registration, sign-in, email verification, password recovery, and the getting-started guide. In an authenticated session it covers the overview and checklist, account and workspace settings, project and task pages, timers and time entries, clients, invoices and print view, reports, team invitations, and Herdr devices and monitoring. The GitHub controls are part of project detail. The tests use a synthetic connection and local responses.

The pages follow the browser light or dark preference. The tests scan both schemes and check the reduced-motion preference.

## Coverage limits (Implemented, v0.8)

Axe tests the rules it can evaluate in the loaded document. An automated pass does not establish WCAG conformance. The app uses inline confirmation controls. The tests check focus when an inline confirmation opens and closes. Manual checks with a screen reader, magnification, touch, and other browsers remain open.

List views can have empty and populated states. Detail pages need a saved record. Authentication forms use blank and filled input states. The HTML getting-started page links to the full plain-text guide.

## Report a problem (Implemented, v0.8)

Use the project issue tracker to report a problem. Include the page name, browser, operating system, and assistive technology. Give the steps to reproduce the problem and say what you expected to happen. Use synthetic data in any screenshot or recording. Remove account data and credentials before you attach a file.
