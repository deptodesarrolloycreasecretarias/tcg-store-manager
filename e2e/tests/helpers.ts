import { expect, type Page, type APIRequestContext } from "@playwright/test";

export const API = "http://127.0.0.1:7777/api";
export const ADMIN = { name: "Admin", pin: "1234" };
export const STAFF = { name: "Daniela", pin: "1111" };

/** Señal estable de sesión iniciada: el botón "Salir" de la barra superior. */
export async function expectLoggedIn(page: Page) {
  await expect(page.getByRole("button", { name: "Salir" })).toBeVisible();
}

/** Inicia sesión desde la pantalla de login (tarjeta de usuario + PIN). */
export async function loginUI(page: Page, user: { name: string; pin: string }) {
  await page.goto("/#/login");
  await page.getByText(user.name, { exact: true }).first().click();
  await page.keyboard.type(user.pin);
  await page.keyboard.press("Enter");
  await expectLoggedIn(page);
}

/** Obtiene un token por API (para preparar datos rápido). */
export async function apiToken(request: APIRequestContext, user: { name: string; pin: string }) {
  const users = await (await request.get(`${API}/auth/users`)).json();
  const u = users.find((x: { name: string }) => x.name === user.name);
  const res = await request.post(`${API}/auth/login`, { data: { userId: u.id, pin: user.pin } });
  expect(res.ok()).toBeTruthy();
  return (await res.json()).token as string;
}

export const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
