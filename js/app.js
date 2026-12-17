// ==========================================
// ATLAS - GESTION DU THEME
// ==========================================

const ATLAS_THEME_KEY = "atlasTheme";

function setAtlasTheme(theme) {
  if (theme !== "dark" && theme !== "light") {
    theme = "dark";
  }

  document.documentElement.setAttribute("data-theme", theme);

  try {
    localStorage.setItem(ATLAS_THEME_KEY, theme);
  } catch (error) {
    console.warn("Impossible de mémoriser le thème.", error);
  }

  const darkButton = document.getElementById("darkThemeButton");
  const lightButton = document.getElementById("lightThemeButton");

  if (darkButton && lightButton) {
    darkButton.classList.toggle("selected", theme === "dark");
    lightButton.classList.toggle("selected", theme === "light");
    darkButton.setAttribute("aria-pressed", String(theme === "dark"));
    lightButton.setAttribute("aria-pressed", String(theme === "light"));
  }

  const themeColor = document.querySelector('meta[name="theme-color"]');

  if (themeColor) {
    themeColor.setAttribute(
      "content",
      theme === "dark" ? "#101522" : "#f3f5f9"
    );
  }
}

function initializeAtlasTheme() {
  let savedTheme = "dark";

  try {
    savedTheme = localStorage.getItem(ATLAS_THEME_KEY) || "dark";
  } catch (error) {
    console.warn("Préférence de thème inaccessible.", error);
  }

  setAtlasTheme(savedTheme);
}

document.addEventListener("DOMContentLoaded", initializeAtlasTheme);