// The theme before the first paint: the system's light or dark (the window
// starts hidden and is shown once drawn). ?theme=light|dark forces one, for
// the preview pictures. External file: the page's policy allows no inline script.
(function () {
  "use strict";
  const asked = new URLSearchParams(location.search).get("theme");
  const mq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
  const apply = () => {
    const dark = asked === "dark" || (asked !== "light" && mq !== null && mq.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  };
  apply();
  if (mq !== null && mq.addEventListener) mq.addEventListener("change", apply);
})();
