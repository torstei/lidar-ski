import { padMenu } from "./gamepad";
import { PLACES } from "./places";

const list = document.getElementById("places")!;

function bestTimes(map: string): [string, number][] {
  const out: [string, number][] = [];
  try {
    const prefix = `ski-best:${map}:`;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const t = Number(localStorage.getItem(key));
      if (t > 0) out.push([key.slice(prefix.length), t]);
    }
  } catch {
    // Storage unavailable: no best times to show.
  }
  return out.sort((a, b) => a[0].localeCompare(b[0], "nb"));
}

const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;

for (const place of PLACES) {
  const card = document.createElement("article");
  card.className = "place";
  const href = `ski.html?map=${encodeURIComponent(place.map)}`;
  card.innerHTML = `
    <h2><a href="${href}"></a></h2>
    <p class="where"></p>
    <p class="about"></p>
    <a class="go" href="${href}">Ski ${place.title} →</a>`;
  card.querySelector("h2 a")!.textContent = place.title;
  card.querySelector(".where")!.textContent = place.where;
  card.querySelector(".about")!.textContent = place.about;
  const times = bestTimes(place.map);
  if (times.length) {
    const ul = document.createElement("ul");
    ul.className = "times";
    for (const [run, t] of times) {
      const li = document.createElement("li");
      const a = document.createElement("a");
      a.href = `${href}&run=${encodeURIComponent(run)}`;
      a.textContent = run;
      li.append(a, ` ${clock(t)}`);
      ul.append(li);
    }
    card.append(ul);
  }
  list.append(card);
}

const gl = document.createElement("canvas").getContext("webgl2");
const touchOnly = matchMedia("(hover: none) and (pointer: coarse)").matches;
if (!gl || touchOnly) {
  document.getElementById("device")!.textContent = !gl
    ? "This browser has no WebGL2, which the game needs. Try a recent Chrome, Firefox or Safari on a computer."
    : "The game is played with a keyboard, so it needs a computer rather than a phone or tablet.";
}

padMenu();
