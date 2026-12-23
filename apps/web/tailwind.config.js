// WEB-01 host (specs/19 "## WEB-01" behaviour 3): the framework's Tailwind 3 preset, from the
// published shell package. The shell ships no compiled CSS: this build generates it.
import chlorofilPreset, { chlorofilContent } from "@chlorofil-os/react/tailwind-preset";

/**
 * Everything themable comes from the `chlorofil` preset; this config adds the app's own files to
 * `content` (which replaces a preset's `content`, so the package's built files are spread in).
 *
 * @type {import('tailwindcss').Config}
 */
export default {
  presets: [chlorofilPreset],
  content: ["./index.html", "./src/**/*.{ts,tsx}", ...chlorofilContent],
};
