import {readFileSync} from "node:fs";
import {renderToStaticMarkup} from "react-dom/server";
import {chromium} from "playwright";
import {generate} from "../src/game/generate.js";
import {around, key, xy} from "../src/game/geometry.js";
import {pid} from "../src/game/piece.js";
import {place, startPuzzle, type PlayState} from "../src/game/play.js";
import {seededRng} from "../src/game/random.js";
import {BagPanel} from "../src/ui/BagPanel.js";
import {PlayBoard, playCells} from "../src/ui/PlayBoard.js";
import type {Key} from "../src/game/types.js";

// Renders public/og.jpg, the 1200x630 image link previews show: the game's own board, drawn by PlayBoard with the
// game's stylesheet, part way through a dealt puzzle, beside the title and what is left in the bag. Archivo Black and
// IBM Plex Mono come from the copies in tests/fixtures/fonts, so it needs no network. Run it with `just og-image` after
// changing how the board looks.
const OUT = "public/og.jpg";
const QUALITY = 85;
// A fixed seed deals the same puzzle on every run. This one shows every kind of piece, closed sides
// included.
const SEED = Number(process.env["OG_SEED"] ?? 1);
const PIECES = 16;
// Left in the bag, so the card shows a puzzle being played rather than a finished picture.
const UNPLACED = 3;

const puzzle = generate(
	PIECES,
	{
		special: true,
		walls: true,
		blank: true,
		power: true,
		ranges: true,
	},
	seededRng(SEED),
);
if (!puzzle) throw new Error(`Seed ${SEED} dealt no puzzle`);

// Lay the solution down one piece at a time, outward from the first, the way a player must: every piece touches one
// already placed. The last few stay in the bag.
const order: Key[] = [];
const first = [...puzzle.labels.keys()][0];
if (first === undefined) throw new Error("The puzzle has no pieces");
const seen = new Set([first]);
order.push(first);
for (let i = 0; i < order.length; i++)
{
	const [x, y] = xy(order[i] ?? first);
	for (const [a, b] of around(x, y))
	{
		const n = key(a, b);
		if (puzzle.labels.has(n) && !seen.has(n))
		{
			seen.add(n);
			order.push(n);
		}
	}
}
let state: PlayState = startPuzzle(puzzle.bag);
for (const k of order.slice(0, order.length - UNPLACED))
{
	const piece = puzzle.labels.get(k);
	if (!piece) throw new Error(`No piece at ${k}`);
	const [x, y] = xy(k);
	state = place(
		{
			...state,
			sel: pid(piece),
		},
		x,
		y,
		1,
	);
}
state =
{
	...state,
	just: null,
};
const view = playCells(state);
if (view.tally.left !== UNPLACED)
	throw new Error(`Placed ${PIECES - view.tally.left} pieces, expected ${PIECES - UNPLACED}`);

const noop = () =>
{
};
const board = renderToStaticMarkup(<PlayBoard view={view} onPlace={noop} onErase={noop} />);
const bag = renderToStaticMarkup(<BagPanel bag={state.bag} selected={null} onPick={null} emptyMessage="" />);

// The game's stylesheet, in the order src/styles/index.css imports it, since the cascade in it depends on that order.
const index = readFileSync("src/styles/index.css", "utf8");
const css = [...index.matchAll(/@import "\.\/([^"]+)";/g)]
	.map(([, file]) => readFileSync(`src/styles/${file}`, "utf8"))
	.join("\n");

const CARD_CSS = `
	html, body { width: 1200px; height: 630px; overflow: hidden; }
	body { padding: 0; min-height: 0; }
	.card { box-sizing: border-box; height: 630px; padding: 44px 56px; display: grid;
		grid-template-columns: 480px 1fr; column-gap: 36px; align-items: center; }
	.card .left { display: flex; flex-direction: column; gap: 26px; }
	.card h1 { font-size: 74px; text-transform: uppercase; }
	.card .tag { font-size: 24px; line-height: 1.4; color: var(--ink); margin: 0; }
	.card .tag em { font-style: normal; color: var(--met); }
	.card .panel { margin: 0; zoom: 1.4; }
	.card .sheet { margin: 0; max-width: none; height: 542px; display: flex; align-items: center; justify-content: center; }
	.card .scroller { overflow: visible; padding: 0; }
`;

const FONT_FILES: Record<string, string> =
{
	"archivo-black-latin.woff2": "Archivo Black:400",
	"ibm-plex-mono-400-latin.woff2": "IBM Plex Mono:400",
	"ibm-plex-mono-500-latin.woff2": "IBM Plex Mono:500",
	"ibm-plex-mono-600-latin.woff2": "IBM Plex Mono:600",
};
const FONT_CSS = Object.entries(FONT_FILES)
	.map(([file, face]) =>
	{
		const [family, weight] = face.split(":");
		return `@font-face{font-family:'${family}';font-style:normal;font-weight:${weight};font-display:block;src:url(https://fonts.gstatic.com/test/${file}) format('woff2')}`;
	})
	.join("\n");

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Archivo+Black&family=IBM+Plex+Mono:wght@400;500;600&display=block" rel="stylesheet">
<style>${css}${CARD_CSS}</style></head>
<body><div class="card">
	<div class="left">
		<h1>Neighbors</h1>
		<p class="tag">Every building must <em>agree</em> with the neighbors touching it.</p>
		<div class="panel"><h2>Buildings</h2><div class="bag">${bag}</div></div>
	</div>
	<div class="sheet">${board}</div>
</div></body></html>`;

const browser = await chromium.launch();
try
{
	const page = await browser.newPage(
		{
			viewport:
			{
				width: 1200,
				height: 630,
			},
		},
	);
	await page.route("https://fonts.googleapis.com/**", async (route) =>
		route.fulfill(
			{
				contentType: "text/css",
				body: FONT_CSS,
			},
		),
	);
	await page.route("https://fonts.gstatic.com/test/*", async (route) =>
		route.fulfill(
			{
				contentType: "font/woff2",
				headers:
				{
					"access-control-allow-origin": "*",
				},
				body: readFileSync(`tests/fixtures/fonts/${new URL(route.request().url()).pathname.split("/").pop()}`),
			},
		),
	);
	await page.setContent(
		html,
		{
			waitUntil: "networkidle",
		},
	);
	// Grow the board to fill the sheet, whatever shape the seed dealt.
	await page.evaluate(() =>
	{
		const sheet = document.querySelector<HTMLElement>(".sheet");
		const grid = document.querySelector<HTMLElement>(".board");
		if (!sheet || !grid) throw new Error("The card has no board");
		const fit = Math.min(
			(sheet.clientWidth - 48) / grid.offsetWidth,
			(sheet.clientHeight - 48) / grid.offsetHeight,
		);
		grid.style.zoom = String(fit);
	});
	const loaded = await page.evaluate(async () =>
	{
		const faces = await Promise.all(
			[
				'92px "Archivo Black"',
				'400 25px "IBM Plex Mono"',
				'500 25px "IBM Plex Mono"',
				'600 25px "IBM Plex Mono"',
			].map(async (font) => document.fonts.load(font, "Neighbors 0123456789")),
		);
		return faces.every((face) => face.length > 0);
	});
	if (!loaded) throw new Error("A font did not load, so the card would show a fallback font");
	await page.screenshot(
		{
			path: OUT,
			type: "jpeg",
			quality: QUALITY,
		},
	);
	console.log(`wrote ${OUT}`);
}
finally
{
	await browser.close();
}
