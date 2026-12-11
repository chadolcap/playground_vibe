// 통신 메시지 Schema 직렬화 테스트 — 서버 payload 타입 그대로 인코딩·디코딩해 값이 같게 돌아오는지
import { test } from "node:test";
import assert from "node:assert/strict";
import * as schema_lib from "@colyseus/schema";
import { GAME_LIST, ROOM_NAME, WIRE_ROOMS, createWireCodec } from "@shared";
import type { OthelloGameStatusPayload, OthelloSelectGameResultPayload, OthelloTurnStartPayload } from "../src/game/othello/othelloTypes";
import type { SteppingGameResultPayload, SteppingGameStatusPayload, SteppingMoveInfoPayload, SteppingMoveInfoResultPayload } from "../src/game/stepping/steppingTypes";
import type { AirhockeyGameResultPayload, AirhockeyGameStatusPayload, AirhockeyLeverMovePayload, AirhockeyPuckMovePayload } from "../src/game/airhockey/airhockeyTypes";
import type { FlagAnswerPayload, FlagOneResultPayload } from "../src/game/flag/flagTypes";

const codec = createWireCodec(schema_lib);

function roundTrip(room_name: string, direction: "c2s" | "s2c" | "res", type: string, plain: unknown): unknown {
    const spec = WIRE_ROOMS[room_name]?.[direction][type];
    assert.ok(spec !== undefined, `${room_name} ${direction} ${type} 정의 없음`);
    return codec.decode(spec, codec.encode(spec, plain));
}

// S→C 게임방 메시지는 envelope 로 보냄
function roundTripEnvelope(room_name: string, type: string, payload: unknown): void {
    const envelope = { type, payload, ts: "12-10 12:00:00:00" };
    assert.deepEqual(roundTrip(room_name, "s2c", type, envelope), envelope);
}

test("모든 게임방에 메시지 정의가 있음", () => {
    assert.ok(WIRE_ROOMS[ROOM_NAME] !== undefined);
    for (const game of GAME_LIST) {
        assert.ok(WIRE_ROOMS[game.room_name] !== undefined, game.room_name);
    }
});

test("park — 소수 좌표·빈 payload·한글 문자열", () => {
    const move = { x: 1.25, z: -3.5, rot_y: 0.1, anim: "walk" };
    assert.deepEqual(roundTrip(ROOM_NAME, "c2s", "move", move), move);
    assert.deepEqual(roundTrip(ROOM_NAME, "c2s", "ride_leave", undefined), {});
    assert.deepEqual(roundTrip(ROOM_NAME, "res", "chat", { text: "안녕 🦆" }), { text: "안녕 🦆" });
});

test("정의에 없는 필드는 버리고, 생략 가능 필드는 없으면 없는 채로", () => {
    assert.deepEqual(roundTrip(ROOM_NAME, "s2c", "chat_say", { session_id: "a", text: "b", extra: 1 }), { session_id: "a", text: "b" });
    assert.deepEqual(roundTrip("game_rps", "s2c", "ONE_RESULT", { type: "ONE_RESULT", payload: { player1: "가위", player2: "가위" }, ts: "" }), {
        type: "ONE_RESULT",
        payload: { player1: "가위", player2: "가위" },
        ts: "",
    });
});

test("오델로 — 맵·좌표 배열·생략 가능 turn/can", () => {
    const turn: OthelloTurnStartPayload = { turn: "u1", can: [{ x: 2, y: 3 }, { x: 4, y: 5 }] };
    roundTripEnvelope("game_othello", "TURN_START", turn);
    const put: OthelloSelectGameResultPayload = { select: { userid: "u1", x: 2, y: 3 }, change: [{ x: 3, y: 3 }] };
    roundTripEnvelope("game_othello", "SELECT_GAME", put);
    roundTripEnvelope("game_othello", "DOLL_SELECT", { select: { "0": "u1", "1": "u2" } });
    const status: OthelloGameStatusPayload = { select: { "1": "u2" }, status0: [{ x: 0, y: 0 }], status1: [] };
    roundTripEnvelope("game_othello", "GAME_STATUS", status);
    roundTripEnvelope("game_othello", "GAME_STATUS", { ...status, turn: "u2", can: [] });
    assert.deepEqual(roundTrip("game_othello", "c2s", "SELECT_GAME", { select: { x: 7, y: 0 } }), { select: { x: 7, y: 0 } });
});

test("점핑 — 이동·상태·결과", () => {
    const move: SteppingMoveInfoPayload = { count: 3, location: { x: 1, y: 2 }, save: "yes" };
    assert.deepEqual(roundTrip("game_stepping", "c2s", "MOVE_INFO", move), move);
    const moved: SteppingMoveInfoResultPayload = { ...move, userid: "u1", life: 2 };
    roundTripEnvelope("game_stepping", "MOVE_INFO", moved);
    const player = { userid: "u1", count: 3, life: 2, location: { x: 1, y: 2 } };
    const status: SteppingGameStatusPayload = { map: 2, player1: player, player2: { ...player, userid: "u2" } };
    roundTripEnvelope("game_stepping", "GAME_STATUS", status);
    roundTripEnvelope("game_stepping", "GAME_STATUS", { ...status, count: 41 });
    const result: SteppingGameResultPayload = {
        winner: { userid: "u1", win_count: 9, score: 65, life: 2 },
        loser: { userid: "u2", win_count: 4, score: 30, life: 0 },
        draw: "Y",
    };
    roundTripEnvelope("game_stepping", "GAME_RESULT", result);
});

test("에어하키 — 소수 좌표·속도·상태", () => {
    const lever: AirhockeyLeverMovePayload = { loc: { x: 0.123456789, y: -0.5 } };
    assert.deepEqual(roundTrip("game_airhockey", "c2s", "LEVER_MOVE", lever), lever);
    const puck: AirhockeyPuckMovePayload = { loc: { x: 0.25, y: 0.75 }, vel: { x: -1.5, y: 2.125 } };
    roundTripEnvelope("game_airhockey", "PUCK_MOVE", puck);
    const status: AirhockeyGameStatusPayload = {
        puck,
        LEVER0: { x: 0.5, y: 0.1 },
        LEVER1: { x: 0.5, y: 0.9 },
        win_count0: 3,
        win_count1: 1,
        server: "u1",
    };
    roundTripEnvelope("game_airhockey", "GAME_STATUS", status);
    const result: AirhockeyGameResultPayload = {
        winner: { userid: "u1", win_count: 7, score: 70 },
        loser: { userid: "u2", win_count: 3, score: 30 },
        draw: "N",
    };
    roundTripEnvelope("game_airhockey", "GAME_RESULT", result);
});

test("청기백기 — 안 누른 깃발(null)은 생략되어 돌아옴", () => {
    const answer: FlagAnswerPayload = { quest: { b: 1, w: null } };
    assert.deepEqual(roundTrip("game_flag", "c2s", "QUEST_SHOW", answer), { quest: { b: 1 } });
    const result: FlagOneResultPayload = { quest: "N", score: 10, answer: { b: null, w: 0 } };
    const envelope = { type: "ONE_RESULT", payload: result, ts: "" };
    assert.deepEqual(roundTrip("game_flag", "s2c", "ONE_RESULT", envelope), { ...envelope, payload: { quest: "N", score: 10, answer: { w: 0 } } });
});
