import koffi from "koffi";
import { Region, screen } from "@nut-tree-fork/nut-js";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

const total = Number(process.argv[2]);
let ready = 0;
let mirages = Number(process.argv[3]);
let success = 0;

if (!Number.isInteger(total) || total <= 0) {
    throw new Error("Потрібно передати додатне ціле значення total.");
}

if (!Number.isInteger(mirages) || mirages < 0) {
    throw new Error("Потрібно передати невід'ємне ціле значення mirages.");
}

const minIntervalMs = 2250;
const maxIntervalMs = 2400;
const meanIntervalMs = (minIntervalMs + maxIntervalMs) / 2;
const stdDevMs = (maxIntervalMs - minIntervalMs) / 6;
const clickJitterPx = 4;

// Область перевірки задається координатами екрана: left, top, width, height.
const colorRegion = new Region(1646, 846, 165, 21);
const targetColor = { R: 2, G: 191, B: 7 }; // зелений
const colorTolerance = 25;

const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const MK_LBUTTON = 0x0001;
const WM_RBUTTONDOWN = 0x0204;
const WM_RBUTTONUP = 0x0205;
const MK_RBUTTON = 0x0002;

const user32 = koffi.load("user32.dll");
const POINT = koffi.struct("POINT", { x: "long", y: "long" });
const HWND = "void *";

const GetCursorPos = user32.func("__stdcall", "GetCursorPos", "bool", [
    koffi.out(koffi.pointer(POINT)),
]);
const WindowFromPoint = user32.func("__stdcall", "WindowFromPoint", HWND, [POINT]);
const GetAncestor = user32.func("__stdcall", "GetAncestor", HWND, [HWND, "uint"]);
const PostMessageW = user32.func("__stdcall", "PostMessageW", "bool", [HWND, "uint", "uintptr", "intptr"]);
const GetAsyncKeyState = user32.func("__stdcall", "GetAsyncKeyState", "int16", ["int"]);

const GA_ROOT = 2;
const VK_F10 = 0x79;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

let paused = false;

function startPauseHotkey() {
    let wasPressed = false;

    return setInterval(() => {
        const isPressed = (GetAsyncKeyState(VK_F10) & 0x8000) !== 0;

        if (isPressed && !wasPressed) {
            paused = !paused;
            console.log(paused ? "⏸ Скрипт поставлено на паузу" : "▶ Скрипт продовжено");
        }

        wasPressed = isPressed;
    }, 50);
}

async function pauseAwareSleep(durationMs) {
    let remainingMs = durationMs;

    while (remainingMs > 0) {
        if (paused) {
            await sleep(100);
            continue;
        }

        const chunkStartedAt = Date.now();
        await sleep(Math.min(100, remainingMs));
        remainingMs -= Date.now() - chunkStartedAt;
    }
}

async function waitUntilResumed() {
    while (paused) {
        await sleep(100);
    }
}

function gaussianRandom(mean, stdDev) {
    let u1 = Math.random();
    let u2 = Math.random();
    while (u1 === 0) u1 = Math.random();

    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return mean + z0 * stdDev;
}

function randomInterval() {
    let interval = gaussianRandom(meanIntervalMs, stdDevMs);

    // зрідка (~3%) імітуємо "відволікання" — довша пауза
    if (Math.random() < 0.03) {
        interval += Math.random() * 2000 + 1000; // +1-3 секунд
    }

    return Math.max(minIntervalMs, Math.floor(interval));
}

/**
 * Невелике випадкове відхилення координати кліку від базової точки.
 * Використовує gaussian, щоб більшість кліків лягали ближче до центру,
 * а рідкісні — ближче до країв діапазону (реалістичніше за uniform).
 */
function jitterCoordinate(base, maxOffsetPx) {
    // stdDev підібраний так, щоб ~99.7% значень вклались у ±maxOffsetPx
    const stdDev = maxOffsetPx / 3;
    const offset = gaussianRandom(0, stdDev);
    const clamped = Math.max(-maxOffsetPx, Math.min(maxOffsetPx, offset));
    return Math.round(base + clamped);
}

function makeMouseLParam(x, y) {
    return (x & 0xffff) | ((y & 0xffff) << 16);
}

function backgroundLeftClick(windowHandle, x, y) {
    const lParam = makeMouseLParam(x, y);
    PostMessageW(windowHandle, WM_LBUTTONDOWN, MK_LBUTTON, lParam);
    PostMessageW(windowHandle, WM_LBUTTONUP, 0, lParam);
}

function backgroundRightClick(windowHandle, x, y) {
    const lParam = makeMouseLParam(x, y);
    PostMessageW(windowHandle, WM_RBUTTONDOWN, MK_RBUTTON, lParam);
    PostMessageW(windowHandle, WM_RBUTTONUP, 0, lParam);
}

function colorMatches(red, green, blue) {
    return Math.abs(red - targetColor.R) <= colorTolerance &&
        Math.abs(green - targetColor.G) <= colorTolerance &&
        Math.abs(blue - targetColor.B) <= colorTolerance;
}

async function hasTargetColor(region) {
    const image = await screen.grabRegion(region);
    const { data, channels, colorMode } = image;

    for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
            const offset = (y * image.width + x) * channels;
            const first = data[offset];
            const second = data[offset + 1];
            const third = data[offset + 2];

            const red = colorMode === 0 ? third : first;
            const green = second;
            const blue = colorMode === 0 ? first : third;

            if (colorMatches(red, green, blue)) {
                return true;
            }
        }
    }

    return false;
}

async function main() {
    const terminal = readline.createInterface({ input, output });
    let isNeboOrPodzemActive = false;
    let isFailAfter5 = false;
    let isFailAfter6 = false;
    let isFailAfter7 = false;
    let isFailAfter8 = false;
    const neboCoords = {x: 1638, y: 301};
    const podzemCoords = {x: 1671, y: 302};

    await terminal.question(
        "Наведіть курсор на потрібне місце в грі й натисніть Enter..."
    );

    const screenPoint = { x: 0, y: 0 };
    if (!GetCursorPos(screenPoint)) {
        terminal.close();
        throw new Error("Не вдалося визначити позицію курсора.");
    }

    const windowUnderCursor = WindowFromPoint(screenPoint);
    const targetWindow = windowUnderCursor
        ? GetAncestor(windowUnderCursor, GA_ROOT)
        : null;

    if (!targetWindow) {
        terminal.close();
        throw new Error("Не вдалося визначити вікно під курсором.");
    }

    backgroundRightClick(targetWindow, screenPoint.x, screenPoint.y);
    await sleep(1000);

    terminal.close();

    console.log("F10 — пауза/продовження, Ctrl+C — завершити");

    const pauseHotkeyTimer = startPauseHotkey();

    while (success <= 9) {
        if (success === 0 && isNeboOrPodzemActive) {
            backgroundLeftClick(targetWindow, 1718, 682);
            isNeboOrPodzemActive = false;
            await pauseAwareSleep(1500);
        }

        if (success === 3) {
            backgroundRightClick(targetWindow, neboCoords.x, neboCoords.y);
            isNeboOrPodzemActive = true;
            await pauseAwareSleep(1500);
        }

        if (isFailAfter5) {
            backgroundLeftClick(targetWindow, 1718, 682);
            await pauseAwareSleep(2000);
            backgroundRightClick(targetWindow, neboCoords.x, neboCoords.y);
            await pauseAwareSleep(2000);
            isFailAfter5 = false;
        }

        if (success === 5 && !isFailAfter6) {
            backgroundLeftClick(targetWindow, 1718, 682);
            await pauseAwareSleep(2000);
            backgroundRightClick(targetWindow, podzemCoords.x, podzemCoords.y);
            await pauseAwareSleep(2000);
        }

        if (isFailAfter6) {
            isFailAfter6 = false;
        }

        if (isFailAfter7) {
            isFailAfter7 = false;
        }

        if (isFailAfter8) {
            isFailAfter8 = false;
        }

        if (success === 9) {
            ready++;
            await waitUntilResumed();
            backgroundLeftClick(targetWindow, 1762, 527);
            success = 0;
            await pauseAwareSleep(2000);
            backgroundLeftClick(targetWindow, 1718, 682);
            isNeboOrPodzemActive = false;

            if (ready === total) {
                console.log("Успіх, всі шмотки заточені!");
                break;
            }

            if (mirages < 9000) {
                console.log('Замало міражів, процес призупинено');
                break;
            }

            if (ready % 8 === 0) {
                screenPoint.x -= 260;
                screenPoint.y += 38;
            } else {
                screenPoint.x += 37;
            }

            await pauseAwareSleep(1000);

            await waitUntilResumed();
            backgroundRightClick(targetWindow, screenPoint.x, screenPoint.y);

            await pauseAwareSleep(2000);
        }

        const jitteredX = jitterCoordinate(1761, clickJitterPx);
        const jitteredY = jitterCoordinate(895, clickJitterPx);

        await waitUntilResumed();
        backgroundLeftClick(targetWindow, jitteredX, jitteredY);
        mirages--;

        const interval = randomInterval();
        await pauseAwareSleep(interval);

        if (isNeboOrPodzemActive) {
            await pauseAwareSleep(300);
        }

        const colorFound = await hasTargetColor(colorRegion);
        if (colorFound) {
            success++
        } else {
            if (success === 5 || success === 6 || success === 7 || success === 8) {
                if (success === 5) {
                    success = 4;
                    isFailAfter5 = true;
                }

                if (success === 6) {
                    success = 5;
                    isFailAfter6 = true;
                }

                if (success === 7) {
                    success = 6;
                    isFailAfter7 = true;
                }

                if (success === 8) {
                    success = 7;
                    isFailAfter8 = true;
                }
            } else {
                success = 0
            }
        }
    }

    clearInterval(pauseHotkeyTimer);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
