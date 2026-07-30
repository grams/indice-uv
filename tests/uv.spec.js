// @ts-check
const { test, expect } = require("@playwright/test");

// Réponse Open-Meteo simulée (déterministe, hors-ligne) pour un lieu donné.
// Les horodatages sont calés sur « aujourd'hui » en UTC (tzOffset 0), pour que
// le calcul de pic/courbe de l'app tombe bien sur la journée courante.
function forecastPayload() {
  const today = new Date().toISOString().slice(0, 10);
  const time = [];
  const uv = [];
  for (let h = 0; h < 24; h++) {
    time.push(`${today}T${String(h).padStart(2, "0")}:00`);
    // Cloche autour de midi, pic ~6.
    uv.push(Math.max(0, +(6 * Math.exp(-((h - 12) ** 2) / 18)).toFixed(2)));
  }
  const d = new Date(today + "T00:00:00Z");
  const daily = { time: [], uv_index_max: [6.2, 8.5, 3.1, 11.4] };
  for (let i = 0; i < 4; i++) {
    daily.time.push(
      new Date(d.getTime() + i * 86400000).toISOString().slice(0, 10),
    );
  }
  return {
    utc_offset_seconds: 0,
    current: { time: `${today}T12:00`, uv_index: 6.2 },
    hourly: { time, uv_index: uv },
    daily,
  };
}

async function mockApi(page) {
  await page.route(/api\.open-meteo\.com/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(forecastPayload()),
    }),
  );
}

// L'app rend d'abord, puis enregistre le service worker (cf. init() dans
// index.html) : `.now` visible ne garantit donc pas que le shell est en cache.
// Sans attente, on coupait le réseau pendant que le worker installait encore, et
// la navigation du reload partait sur le réseau — d'où un test instable.
// Attendre `controller` couvre toute la séquence : il n'est renseigné qu'après
// activation (via clients.claim), et l'activation implique addAll(SHELL) terminé
// puisque install l'enveloppe dans waitUntil.
// NB : le prédicat doit rester synchrone. waitForFunction n'attend pas une
// fonction async — elle voit la Promise retournée, la juge truthy et rend la
// main aussitôt. `controller` est justement lisible de façon synchrone.
async function waitForServiceWorker(page) {
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

test("affiche l'indice UV, la courbe, les 3 jours et l'échelle", async ({
  page,
}) => {
  await mockApi(page);
  await page.goto("/#48.85,2.35,Paris");
  const main = page.locator("#main");
  await expect(main).toContainText("Paris");
  // UV courant 6.2 -> arrondi 6 -> niveau Élevé, cohérent avec l'échelle 6-7.
  await expect(main.locator(".gauge .val")).toHaveText("6");
  await expect(main.locator(".now .lvlname")).toHaveText("Élevé");
  await expect(main.locator(".chart")).toBeVisible();
  // 3 cartes de prévision : demain 8.5 (Très élevé), +2 3.1 (Faible), +3 11.4 (Extrême).
  const days = main.locator(".day");
  await expect(days).toHaveCount(3);
  await expect(days.nth(0)).toContainText("Très élevé");
  await expect(days.nth(2)).toContainText("Extrême");
  // Échelle pédagogique : 5 niveaux, ligne « Élevé » surlignée.
  await expect(main.locator(".scale .lvl")).toHaveCount(5);
  await expect(main.locator(".scale .lvl.on")).toContainText("Élevé");
});

test("échelle : le libellé du niveau et sa description sont sur deux lignes", async ({
  page,
}) => {
  await mockApi(page);
  await page.goto("/#48.85,2.35,Paris");
  // Sans mise en page en colonne, les deux spans se collaient (« ModéréChapeau… »).
  for (const row of await page.locator(".scale .lvl").all()) {
    const name = await row.locator(".n").boundingBox();
    const desc = await row.locator(".r").boundingBox();
    expect(desc.y).toBeGreaterThanOrEqual(name.y + name.height);
  }
});

test("le hash encode le lieu (bookmarkable)", async ({ page }) => {
  await mockApi(page);
  await page.goto("/#48.85,2.35,Paris");
  await expect(page.locator("#main .now")).toBeVisible();
  expect(decodeURIComponent(page.url())).toContain("#48.85,2.35,Paris");
});

test("fonctionne hors-ligne depuis le cache", async ({ page, context }) => {
  await mockApi(page);
  await page.goto("/#48.85,2.35,Paris");
  await expect(page.locator("#main .now")).toBeVisible();
  await waitForServiceWorker(page);
  // Coupe le réseau : au rechargement, l'app doit rendre depuis le snapshot localStorage.
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("#main .now")).toBeVisible();
  await expect(page.locator("#updated")).toContainText("hors-ligne");
});
