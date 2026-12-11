// 관심 영역 테스트 — 가까운 플레이어·CRAZY BUMP 만 보기에 넣고, 경계에서는 들어오는 반경과 나가는 반경을 다르게
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Client } from "@colyseus/core";
import { Encoder } from "@colyseus/schema";
import { AOI_RULE, RIDES, RIDE_ID } from "@shared";
import { InterestManager } from "../src/rooms/interest";
import { CrazyBumpCar, ParkState, Player, VIEW_TAG } from "../src/schema/ParkState";

function setup() {
    const state = new ParkState();
    // 보기(StateView)는 상태가 인코더에 붙어 있어야 동작
    new Encoder(state);
    state.crazy_bump_cars.push(new CrazyBumpCar({ x: 0, z: 0, heading: 0 }));
    const interest = new InterestManager({ players: state.players, cars: state.crazy_bump_cars, positionOf: (player) => player });
    const add = (id: string, x: number, z: number): { player: Player; client: Client } => {
        const player = new Player({ session_id: id, name: id, color: "#000000", x, y: 0, z, rot_y: 0 });
        state.players.set(id, player);
        const client = { sessionId: id } as unknown as Client;
        interest.join(client, player);
        return { player, client };
    };
    return { state, interest, add };
}

// 보는 사람(viewer)에게 대상이 어느 구간으로 보이는지 — 그 구간 태그 필드만 보임
function levelOf(viewer: Client, target: Player | CrazyBumpCar): "near" | "mid" | "far" {
    const view = viewer.view;
    if (view?.hasTag(target, VIEW_TAG.NEAR) === true) {
        return "near";
    }
    return view?.hasTag(target, VIEW_TAG.MID) === true ? "mid" : "far";
}

test("거리 3구간: 가까움·중간·먼 것, 내 플레이어는 항상 보임", () => {
    const { add } = setup();
    const a = add("a", -60, -60);
    const near = add("b", -60 + AOI_RULE.NEAR_RADIUS - 1, -60);
    const mid = add("c", -60 + AOI_RULE.MID_RADIUS - 1, -60);
    const far = add("d", 60, 60);
    assert.equal(levelOf(a.client, a.player), "near");
    assert.equal(levelOf(a.client, near.player), "near");
    assert.equal(levelOf(a.client, mid.player), "mid");
    assert.equal(levelOf(a.client, far.player), "far");
});

test("경계: 들어오는 반경 밖·나가는 반경 안에서는 상태 유지", () => {
    const { interest, add } = setup();
    const a = add("a", -60, -60);
    const b = add("b", -60 + AOI_RULE.NEAR_RADIUS + 2, -60);
    assert.equal(levelOf(a.client, b.player), "mid");
    b.player.x = -60 + AOI_RULE.NEAR_RADIUS - 1;
    interest.update();
    assert.equal(levelOf(a.client, b.player), "near");
    // 나가는 반경 안 — 아직 가까움
    b.player.x = -60 + AOI_RULE.NEAR_RADIUS + AOI_RULE.LEAVE_MARGIN - 1;
    interest.update();
    assert.equal(levelOf(a.client, b.player), "near");
    b.player.x = -60 + AOI_RULE.NEAR_RADIUS + AOI_RULE.LEAVE_MARGIN + 1;
    interest.update();
    assert.equal(levelOf(a.client, b.player), "mid");
    // 바깥 구간으로 나갈 때 중간·거친 위치를 바로 맞춤
    assert.ok(Math.abs(b.player.mid_x - b.player.x) < 1e-3);
    assert.ok(Math.abs(b.player.far_x - b.player.x) < 1e-3);
    b.player.x = -60 + AOI_RULE.MID_RADIUS + AOI_RULE.LEAVE_MARGIN + 1;
    interest.update();
    assert.equal(levelOf(a.client, b.player), "far");
});

test("CRAZY BUMP 는 경기장 근처이거나 탄 사람에게만 정확한 위치", () => {
    const { state, interest, add } = setup();
    const arena = RIDES[RIDE_ID.CRAZY_BUMP];
    const near = add("near", arena.x, arena.z + 15);
    const far = add("far", -70, 70);
    const car = state.crazy_bump_cars[0];
    assert.equal(levelOf(near.client, car), "near");
    assert.equal(levelOf(far.client, car), "far");
    far.player.ride_id = RIDE_ID.CRAZY_BUMP;
    interest.update();
    assert.equal(levelOf(far.client, car), "near");
});
