// 이동 검증 테스트 (이동 예산 방식)
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAP_EDGE_MARGIN, MAP_HALF, MOVE_PATH_RULE, MOVE_RULE, samplePath } from "@shared";
import { checkMove, createBaseline, parseMovePathPayload, parseMovePayload, type MoveBaseline } from "../src/logic/movement";
import { PlayerMovement } from "../src/rooms/playerMovement";
import { Player } from "../src/schema/ParkState";

const allowed_speed = MOVE_RULE.RUN_SPEED * MOVE_RULE.SPEED_TOLERANCE;

function move(x: number, z: number, extra: Record<string, unknown> = {}): unknown {
    return { x, z, rot_y: 0, anim: "walk", ...extra };
}

// 예산이 바닥난 상태 (방금 최대로 이동한 직후)
function emptyBaseline(x = 0, z = 0, time = 1000): MoveBaseline {
    return { x, z, time, budget: 0 };
}

test("정상 속도의 이동은 허용", () => {
    const result = checkMove(emptyBaseline(), move(MOVE_RULE.MAX_SPEED, 0), 2000);
    assert.equal(result.ok, true);
});

test("달리기 속도의 이동도 허용", () => {
    const result = checkMove(emptyBaseline(), move(MOVE_RULE.RUN_SPEED, 0), 2000);
    assert.equal(result.ok, true);
});

test("허용 속도를 넘는 이동(순간이동)은 거부", () => {
    const result = checkMove(emptyBaseline(), move(allowed_speed + 1, 0), 2000);
    assert.equal(result.ok, false);
    assert.equal(result.ok === false && result.reason, "speed");
});

test("오래 멈춘 뒤에도 예산은 1초분까지만 쌓인다", () => {
    const result = checkMove(emptyBaseline(), move(allowed_speed * 2, 0), 11000);
    assert.equal(result.ok === false && result.reason, "speed");
});

test("회귀: 패킷이 몰려 도착해도 정상 속도 이동은 모두 통과", () => {
    // 달리기 속도보다 조금 빠르게(허용 범위 안) 15Hz 전송, 단 네트워크에서 2개씩 같은 시각에 도착
    const speed = MOVE_RULE.RUN_SPEED + 0.5;
    const step = speed / MOVE_RULE.SEND_RATE;
    let baseline = createBaseline(0, 0, 0);
    let x = 0;
    for (let index = 1; index <= 60; index += 1) {
        x += step;
        const arrive_time = Math.ceil(index / 2) * 2 * (1000 / MOVE_RULE.SEND_RATE);
        const result = checkMove(baseline, move(x, 0), arrive_time);
        assert.equal(result.ok, true, `${index}번째 패킷 거부`);
        baseline = result.baseline;
    }
});

test("허용 속도를 꾸준히 넘으면 예산이 바닥나 결국 거부", () => {
    // 허용 속도의 1.3배로 계속 이동
    const step = (allowed_speed * 1.3) / MOVE_RULE.SEND_RATE;
    let baseline = createBaseline(0, 0, 0);
    let x = 0;
    let rejected = false;
    for (let index = 1; index <= 60 && !rejected; index += 1) {
        x += step;
        const result = checkMove(baseline, move(x, 0), index * (1000 / MOVE_RULE.SEND_RATE));
        rejected = !result.ok;
        baseline = result.baseline;
    }
    assert.equal(rejected, true);
});

test("맵 밖 좌표는 거부", () => {
    const edge = MAP_HALF - MAP_EDGE_MARGIN;
    assert.equal(checkMove(emptyBaseline(edge), move(edge, 0), 2000).ok, true);
    const outside = checkMove(emptyBaseline(edge), move(edge + 0.5, 0), 2000);
    assert.equal(outside.ok === false && outside.reason, "outside");
});

test("숫자가 아니거나 무한대·NaN 이면 거부", () => {
    assert.equal(parseMovePayload(null), null);
    assert.equal(parseMovePayload("move"), null);
    assert.equal(parseMovePayload(move(Number.NaN, 0)), null);
    assert.equal(parseMovePayload(move(Number.POSITIVE_INFINITY, 0)), null);
    assert.equal(parseMovePayload({ x: "1", z: 0, rot_y: 0, anim: "walk" }), null);
});

test("클라이언트는 sit 애니메이션을 직접 보낼 수 없음", () => {
    assert.equal(parseMovePayload(move(0, 0, { anim: "sit" })), null);
    assert.equal(parseMovePayload(move(0, 0, { anim: "fly" })), null);
    assert.notEqual(parseMovePayload(move(0, 0, { anim: "idle" })), null);
});

test("캐릭터 동작 메뉴의 동작(바닥 앉기·인사·점프·먹기)은 보낼 수 있음", () => {
    for (const anim of ["sit_ground", "wave", "jump", "eat"]) {
        assert.equal(parseMovePayload(move(0, 0, { anim }))?.anim, anim);
    }
});

// ── 클릭 이동 경로 (MOVE_PATH) ───────────────────────────────
test("경로 위치: 출발·중간·꺾임 뒤·도착", () => {
    const path = [0, 0, 0, 4, 3, 4];
    assert.deepEqual(samplePath(path, 2, 0), { x: 0, z: 0, heading: 0, done: false });
    assert.equal(samplePath(path, 2, 1).z, 2);
    const after_corner = samplePath(path, 2, 2.5);
    assert.equal(after_corner.z, 4);
    assert.ok(Math.abs(after_corner.x - 1) < 1e-9);
    assert.ok(Math.abs(after_corner.heading - Math.PI / 2) < 1e-9);
    assert.deepEqual(samplePath(path, 2, 10), { x: 3, z: 4, heading: Math.PI / 2, done: true });
});

test("경로 위치: 길이 0 구간은 건너뜀", () => {
    assert.deepEqual(samplePath([1, 1, 1, 1, 1, 3], 1, 1), { x: 1, z: 2, heading: 0, done: false });
});

test("경로 검증: 꺾임점 수·맵 밖·빠르기", () => {
    assert.notEqual(parseMovePathPayload({ path: [0, 0, 1, 1], speed: MOVE_RULE.MAX_SPEED }), null);
    assert.equal(parseMovePathPayload({ path: [0, 0, 1], speed: 1 }), null);
    assert.equal(parseMovePathPayload({ path: [0, 0], speed: 1 }), null);
    assert.equal(parseMovePathPayload({ path: [0, 0, MAP_HALF + 5, 0], speed: 1 }), null);
    assert.equal(parseMovePathPayload({ path: [0, 0, 1, 1], speed: MOVE_RULE.RUN_SPEED + 0.1 }), null);
    assert.equal(parseMovePathPayload({ path: [0, 0, 1, 1], speed: 0 }), null);
    assert.equal(parseMovePathPayload({ path: new Array((MOVE_PATH_RULE.MAX_POINTS + 1) * 2).fill(0), speed: 1 }), null);
});

test("경로 걷기: 걷는 중 위치는 계산만 하고, 도착 MOVE 로 확정", () => {
    let room_ms = 0;
    const movement = new PlayerMovement(() => room_ms, () => room_ms);
    const player = new Player({ session_id: "a", name: "a", color: "#000000", x: 0, y: 0, z: 0, rot_y: 0 });
    movement.reset("a", 0, 0);
    assert.equal(movement.applyPath(player, { path: [0, 0, 0, 10], speed: 2 }), null);
    assert.equal(player.path.length, 4);
    room_ms = 2000;
    // 걷는 중: 상태(x·z)는 출발 위치 그대로, 거리 판정용 위치는 계산값
    assert.equal(player.z, 0);
    assert.equal(movement.positionOf(player).z, 4);
    room_ms = 5000;
    assert.equal(movement.applyMove(player, move(0, 10)), null);
    assert.equal(player.z, 10);
    assert.equal(player.path.length, 0);
});

test("경로 걷기: 출발 위치가 순간이동이면 거부", () => {
    const movement = new PlayerMovement(() => 0, () => 0);
    const player = new Player({ session_id: "a", name: "a", color: "#000000", x: 0, y: 0, z: 0, rot_y: 0 });
    movement.reset("a", 0, 0);
    assert.deepEqual(movement.applyPath(player, { path: [30, 0, 30, 10], speed: 2 }), { x: 0, z: 0 });
    assert.equal(player.path.length, 0);
});
