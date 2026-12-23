export const APP_TITLE = "Software Factory";

export function pageTitle(label?: string): string {
  return label ? `${label} · ${APP_TITLE}` : APP_TITLE;
}
