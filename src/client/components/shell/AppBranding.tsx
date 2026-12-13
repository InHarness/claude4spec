import { C4sLogoIcon } from '../C4sLogoIcon.js';

/**
 * M50 `8h2a734u` — the application branding, a shell element at the top of the
 * rail, above `Home`, on every route with a rail (2.1.158). It links to the
 * product page in a new tab and leads to no route of the application.
 */
export function AppBranding() {
  return (
    <a
      href="https://claude4spec.inharness.ai"
      target="_blank"
      rel="noopener noreferrer"
      className="flex items-center justify-center"
      style={{ width: 22, height: 22, flexShrink: 0 }}
      title="claude4spec.inharness.ai"
    >
      <C4sLogoIcon size={22} />
    </a>
  );
}
