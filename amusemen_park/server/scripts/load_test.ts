// 부하 측정 — 한 park 방에 봇 N명을 넣고, 봇 1명이 받는 바이트와 서버 CPU 를 잰다
// 실행: cd server && node --import tsx scripts/load_test.ts --bots 100 --moving 0.5 --seconds 10
//   --bots     봇 수 (방 정원도 이 수로 늘린 전용 서버를 따로 띄움 — 개발 서버와 무관)
//   --moving   움직이는 봇 비율 (나머지는 제자리)
//   --seconds  측정 시간 (그 앞에 WARMUP_SECONDS 동안 예열)
//   --mode     wasd: 위치를 15Hz 로 계속 전송(MOVE) / click: 클릭 이동 경로(MOVE_PATH)를 보내고 도착하면 MOVE 로 확정, 바로 다음 경로
// 받은 바이트는 WebSocket 프레임 본문 기준 (프레임 머리 2~4바이트·TCP/IP 머리는 제외)
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as schema_lib from "@colyseus/schema";
import { Server, type Client as ServerClient } from "@colyseus/core";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { CLIENT_MESSAGE, MAP_HALF, MOVE_RULE, PLAYER_ANIM, ROOM_NAME, SERVER_MESSAGE, WIRE_ROOMS, createWireCodec, samplePath } from "@shared";
import { ParkRoom } from "../src/rooms/ParkRoom";
// SDK 는 클라이언트 쪽에만 설치되어 있음
import { Client } from "../../client/node_modules/@colyseus/sdk/build/index.mjs";

const PORT = 2599;
const WARMUP_SECONDS = 4;
// 봇이 돌아다니는 범위 (맵 가장자리에서 이만큼 안쪽)
const WALK_LIMIT = MAP_HALF - 6;

function readArg(name: string, fallback: number): number {
    const index = process.argv.indexOf(`--${name}`);
    const value = index < 0 ? NaN : Number(process.argv[index + 1]);
    return Number.isFinite(value) ? value : fallback;
}

const bot_count = readArg("bots", 100);
const moving_ratio = readArg("moving", 0.5);
const measure_seconds = readArg("seconds", 10);
const click_mode = process.argv.includes("click");

// ── 서버 프로세스 ─────────────────────────────────────────────
// 정원만 늘리고, 입장 위치를 맵 전체에 흩음 (입구에 몰려 있으면 거리 기준 측정이 왜곡됨)
class LoadTestRoom extends ParkRoom {
    maxClients = bot_count;

    onJoin(client: ServerClient): void {
        super.onJoin(client);
        const player = this.state.players.get(client.sessionId);
        if (player === undefined) {
            return;
        }
        player.x = (Math.random() * 2 - 1) * WALK_LIMIT;
        player.z = (Math.random() * 2 - 1) * WALK_LIMIT;
        (this as unknown as { movement: { reset(id: string, x: number, z: number): void } }).movement.reset(client.sessionId, player.x, player.z);
    }
}

async function runServer(): Promise<void> {
    const game_server = new Server({ transport: new WebSocketTransport() });
    game_server.define(ROOM_NAME, LoadTestRoom);
    await game_server.listen(PORT);
    let cpu_start = process.cpuUsage();
    let time_start = performance.now();
    process.on("message", (message) => {
        if (message === "cpu-start") {
            cpu_start = process.cpuUsage();
            time_start = performance.now();
        } else if (message === "cpu-end") {
            const used = process.cpuUsage(cpu_start);
            const elapsed_ms = performance.now() - time_start;
            process.send?.({ cpu_ratio: (used.user + used.system) / 1000 / elapsed_ms });
        } else if (message === "stop") {
            process.exit(0);
        }
    });
    process.send?.("ready");
}

// ── 봇 프로세스 ───────────────────────────────────────────────
const codec = createWireCodec(schema_lib);
const MOVE_SPEC = WIRE_ROOMS.park.c2s[CLIENT_MESSAGE.MOVE];
const MOVE_PATH_SPEC = WIRE_ROOMS.park.c2s[CLIENT_MESSAGE.MOVE_PATH];

interface Bot {
    room: any;
    moving: boolean;
    x: number;
    z: number;
    heading: number;
    turn_in: number;
    bytes: number;
    frames: number;
    corrections: number;
    // 클릭 모드: 걷고 있는 경로와 걸은 시간
    path: number[] | null;
    path_elapsed: number;
}

function countBytes(bot: Bot): void {
    const events = bot.room.connection.events;
    const original = events.onmessage;
    events.onmessage = (event: { data: ArrayBuffer }) => {
        bot.bytes += event.data.byteLength;
        bot.frames += 1;
        original(event);
    };
}

// 클릭 이동: 지금 자리에서 꺾임점 1~3개(각 10~25m)를 거쳐 가는 경로
function makePath(bot: Bot): number[] {
    const path = [bot.x, bot.z];
    let x = bot.x;
    let z = bot.z;
    for (let turn = 1 + Math.floor(Math.random() * 3); turn > 0; turn -= 1) {
        const heading = Math.random() * Math.PI * 2;
        const length = 10 + Math.random() * 15;
        x = Math.max(-WALK_LIMIT, Math.min(WALK_LIMIT, x + Math.sin(heading) * length));
        z = Math.max(-WALK_LIMIT, Math.min(WALK_LIMIT, z + Math.cos(heading) * length));
        path.push(x, z);
    }
    return path;
}

function stepClickBot(bot: Bot, delta: number): void {
    if (bot.path !== null) {
        bot.path_elapsed += delta;
        const walk = samplePath(bot.path, MOVE_RULE.MAX_SPEED, bot.path_elapsed);
        if (!walk.done) {
            return;
        }
        // 도착 — 그 자리를 MOVE 로 확정 (실제 클라이언트와 같은 흐름)
        bot.x = walk.x;
        bot.z = walk.z;
        bot.room.sendBytes(CLIENT_MESSAGE.MOVE, codec.encode(MOVE_SPEC, { x: walk.x, z: walk.z, rot_y: walk.heading, anim: PLAYER_ANIM.IDLE }));
    }
    bot.path = makePath(bot);
    bot.path_elapsed = 0;
    bot.room.sendBytes(CLIENT_MESSAGE.MOVE_PATH, codec.encode(MOVE_PATH_SPEC, { path: bot.path, speed: MOVE_RULE.MAX_SPEED }));
}

function stepBot(bot: Bot, delta: number): void {
    if (click_mode) {
        stepClickBot(bot, delta);
        return;
    }
    bot.turn_in -= delta;
    if (bot.turn_in <= 0) {
        bot.heading = Math.random() * Math.PI * 2;
        bot.turn_in = 2 + Math.random() * 3;
    }
    let x = bot.x + Math.sin(bot.heading) * MOVE_RULE.MAX_SPEED * delta;
    let z = bot.z + Math.cos(bot.heading) * MOVE_RULE.MAX_SPEED * delta;
    // 가장자리에 닿으면 반대로 돌아섬
    if (Math.abs(x) > WALK_LIMIT || Math.abs(z) > WALK_LIMIT) {
        bot.heading += Math.PI;
        x = bot.x;
        z = bot.z;
    }
    bot.x = x;
    bot.z = z;
    const payload = { x, z, rot_y: bot.heading, anim: PLAYER_ANIM.WALK };
    bot.room.sendBytes(CLIENT_MESSAGE.MOVE, codec.encode(MOVE_SPEC, payload));
}

function waitFor<T>(child: ChildProcess, test: (message: unknown) => T | undefined): Promise<T> {
    return new Promise((resolve) => {
        const listener = (message: unknown): void => {
            const value = test(message);
            if (value !== undefined) {
                child.off("message", listener);
                resolve(value);
            }
        };
        child.on("message", listener);
    });
}

async function runBots(): Promise<void> {
    const child = fork(fileURLToPath(import.meta.url), ["--server", ...process.argv.slice(2)], {
        execArgv: ["--import", "tsx"],
        stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    await waitFor(child, (message) => (message === "ready" ? true : undefined));

    const client = new Client(`ws://localhost:${PORT}`);
    const bots: Bot[] = [];
    const first = await client.joinOrCreate(ROOM_NAME, { name: "봇000" });
    const rooms = [first];
    // 같은 방에 넣기 위해 나머지는 방 ID 로 입장 (동시에 joinOrCreate 하면 방이 여러 개 생길 수 있음)
    for (let start = 1; start < bot_count; start += 10) {
        const batch = [];
        for (let no = start; no < Math.min(start + 10, bot_count); no += 1) {
            batch.push(client.joinById(first.roomId, { name: `봇${String(no).padStart(3, "0")}` }));
        }
        rooms.push(...await Promise.all(batch));
    }
    // 입장 직후에는 전체 상태가 아직 오지 않았을 수 있음 — 내 위치를 받은 뒤 걷기 시작
    await new Promise((resolve) => setTimeout(resolve, 1000));
    for (const [index, room] of rooms.entries()) {
        const me = room.state?.players?.get(room.sessionId);
        const bot: Bot = {
            room,
            moving: index < Math.round(bot_count * moving_ratio),
            x: me?.x ?? 0,
            z: me?.z ?? 0,
            heading: Math.random() * Math.PI * 2,
            turn_in: Math.random() * 3,
            bytes: 0,
            frames: 0,
            corrections: 0,
            path: null,
            path_elapsed: 0,
        };
        countBytes(bot);
        // 서버가 이동을 거부하면 오는 메시지 — 측정이 정상인지 확인용 (범퍼카 충돌 알림은 무시)
        room.onMessage(SERVER_MESSAGE.MOVE_CORRECTION, () => {
            bot.corrections += 1;
        });
        room.onMessage(SERVER_MESSAGE.CRAZY_BUMP_HIT, () => undefined);
        bots.push(bot);
    }

    const interval_ms = 1000 / MOVE_RULE.SEND_RATE;
    const timer = setInterval(() => {
        for (const bot of bots) {
            if (bot.moving) {
                stepBot(bot, interval_ms / 1000);
            }
        }
    }, interval_ms);

    await new Promise((resolve) => setTimeout(resolve, WARMUP_SECONDS * 1000));
    for (const bot of bots) {
        bot.bytes = 0;
        bot.frames = 0;
    }
    child.send("cpu-start");
    await new Promise((resolve) => setTimeout(resolve, measure_seconds * 1000));
    child.send("cpu-end");
    const { cpu_ratio } = await waitFor(child, (message) => (message as { cpu_ratio?: number })?.cpu_ratio !== undefined ? message as { cpu_ratio: number } : undefined);
    clearInterval(timer);

    const total_bytes = bots.reduce((sum, bot) => sum + bot.bytes, 0);
    const total_frames = bots.reduce((sum, bot) => sum + bot.frames, 0);
    const per_bot = total_bytes / bots.length / measure_seconds;
    const max_bot = Math.max(...bots.map((bot) => bot.bytes)) / measure_seconds;
    console.log(`봇 ${bots.length}명 (움직임 ${Math.round(bot_count * moving_ratio)}명, ${click_mode ? "클릭 이동" : "위치 연속 전송"}), 측정 ${measure_seconds}초`);
    console.log(`  봇 1명 수신: 평균 ${(per_bot / 1024).toFixed(2)} KB/s, 최대 ${(max_bot / 1024).toFixed(2)} KB/s, 프레임 ${(total_frames / bots.length / measure_seconds).toFixed(1)}개/s`);
    console.log(`  서버 송신 합계: ${(total_bytes / measure_seconds / 1024).toFixed(1)} KB/s (${(total_bytes * 8 / measure_seconds / 1e6).toFixed(2)} Mbps)`);
    console.log(`  이동 거부(move_correction): ${bots.reduce((sum, bot) => sum + bot.corrections, 0)}회`);
    console.log(`  서버 CPU: ${(cpu_ratio * 100).toFixed(1)}% (코어 1개 기준)`);

    await Promise.all(rooms.map((room) => room.leave().catch(() => undefined)));
    child.send("stop");
    process.exit(0);
}

if (process.argv.includes("--server")) {
    void runServer();
} else {
    runBots().catch((error: unknown) => {
        console.error("[load_test] 실패", error);
        process.exit(1);
    });
}
