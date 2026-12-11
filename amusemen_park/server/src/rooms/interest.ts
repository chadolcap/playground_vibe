// 관심 영역 — 클라이언트마다 다른 플레이어·CRAZY BUMP 를 거리 3구간으로 나눠 StateView 에 구간 태그로 넣음 (shared AOI_RULE)
//   가까움(VIEW_TAG.NEAR): 정확한 위치(x·z·rot_y / heading)를 매 패치(20Hz)
//   중간(VIEW_TAG.MID): 중간 위치(mid_*)를 AOI_RULE.MID_RATE 로
//   먼 것: 보기에 넣지 않음 — 모두가 받는 거친 위치(far_*)를 AOI_RULE.FAR_RATE 로
// mid_*·far_* 는 바뀐 경우에만 갱신 → 서 있으면 전송 없음
// 구간 경계: 반경 안으로 들어오면 안쪽 구간, 반경 + LEAVE_MARGIN 밖으로 나가야 바깥 구간 (경계에서 깜빡이지 않게)
import type { Client } from "@colyseus/core";
import { StateView } from "@colyseus/schema";
import { AOI_RULE, CRAZY_BUMP, RIDES, RIDE_ID } from "@shared";
import { VIEW_TAG, type CrazyBumpCar, type Player } from "../schema/ParkState";

// 위치를 새로 보낼 만큼의 변화 (m / 라디안) — 중간 구간은 더 촘촘히
const MID_MOVE_EPSILON = 0.05;
const MID_TURN_EPSILON = 0.05;
const FAR_MOVE_EPSILON = 0.2;
const FAR_TURN_EPSILON = 0.15;
// CRAZY BUMP 는 경기장 가장자리 기준 (중심에서 경기장 반 대각선만큼 뺀 거리)
const ARENA_REACH = Math.hypot(CRAZY_BUMP.ARENA_WIDTH, CRAZY_BUMP.ARENA_DEPTH) / 2;

const LEVEL = { FAR: 0, MID: 1, NEAR: 2 } as const;
type Level = (typeof LEVEL)[keyof typeof LEVEL];

interface Viewer {
    client: Client;
    // 다른 플레이어 session_id → 지금 구간 (없으면 먼 것)
    levels: Map<string, Level>;
    cars_level: Level;
}

export interface InterestSource {
    players: ReadonlyMap<string, Player>;
    cars: Iterable<CrazyBumpCar>;
    // 지금 위치 (클릭 이동 중이면 경로에서 계산)
    positionOf(player: Player): { x: number; z: number };
}

interface IntervalClock {
    setInterval(callback: () => void, ms: number): unknown;
}

// 지금 구간과 거리로 다음 구간 (나가는 쪽만 LEAVE_MARGIN 만큼 늦춤)
function nextLevel(current: Level, distance: number): Level {
    if (distance < AOI_RULE.NEAR_RADIUS || (current === LEVEL.NEAR && distance <= AOI_RULE.NEAR_RADIUS + AOI_RULE.LEAVE_MARGIN)) {
        return LEVEL.NEAR;
    }
    if (distance < AOI_RULE.MID_RADIUS || (current !== LEVEL.FAR && distance <= AOI_RULE.MID_RADIUS + AOI_RULE.LEAVE_MARGIN)) {
        return LEVEL.MID;
    }
    return LEVEL.FAR;
}

function tagOf(level: Level): number | null {
    return level === LEVEL.NEAR ? VIEW_TAG.NEAR : level === LEVEL.MID ? VIEW_TAG.MID : null;
}

// x·z·방향을 prefix_x·prefix_z·prefix_방향 으로 복사 (force 가 아니면 일정 이상 바뀌었을 때만 — 안 바뀌면 패치가 나가지 않음)
function copyPose(target: Player | CrazyBumpCar, prefix: "mid" | "far", heading_key: "rot_y" | "heading", force: boolean): void {
    const fields = target as unknown as Record<string, number>;
    const move_epsilon = prefix === "mid" ? MID_MOVE_EPSILON : FAR_MOVE_EPSILON;
    const turn_epsilon = prefix === "mid" ? MID_TURN_EPSILON : FAR_TURN_EPSILON;
    const changed = Math.abs(fields.x - fields[`${prefix}_x`]) > move_epsilon
        || Math.abs(fields.z - fields[`${prefix}_z`]) > move_epsilon
        || turnedMore(fields[`${prefix}_${heading_key}`], fields[heading_key], turn_epsilon);
    if (force || changed) {
        fields[`${prefix}_x`] = fields.x;
        fields[`${prefix}_z`] = fields.z;
        fields[`${prefix}_${heading_key}`] = fields[heading_key];
    }
}

function turnedMore(from: number, to: number, epsilon: number): boolean {
    return Math.abs(Math.atan2(Math.sin(to - from), Math.cos(to - from))) > epsilon;
}

export class InterestManager {
    private readonly viewers = new Map<string, Viewer>();
    private readonly source: InterestSource;

    constructor(source: InterestSource) {
        this.source = source;
    }

    // 구간 판정·중간 위치·거친 위치 갱신을 방 시계에 등록
    start(clock: IntervalClock): void {
        clock.setInterval(() => this.update(), 1000 / AOI_RULE.UPDATE_RATE);
        clock.setInterval(() => this.syncAll(false), 1000 / AOI_RULE.MID_RATE);
        clock.setInterval(() => this.syncAll(true), 1000 / AOI_RULE.FAR_RATE);
    }

    // 입장·재접속 — 새 보기를 만들고 내 플레이어는 항상 가까움 (재접속하면 Client 객체가 바뀜)
    join(client: Client, player: Player): void {
        const view = new StateView();
        client.view = view;
        view.add(player, VIEW_TAG.NEAR);
        this.syncAll(false);
        this.syncAll(true);
        this.viewers.set(client.sessionId, { client, levels: new Map(), cars_level: LEVEL.FAR });
        this.update();
    }

    leave(session_id: string): void {
        this.viewers.delete(session_id);
        for (const viewer of this.viewers.values()) {
            viewer.levels.delete(session_id);
        }
    }

    // AOI_RULE.UPDATE_RATE 로 호출 — 보는 사람마다 다른 플레이어·CRAZY BUMP 의 구간을 다시 정함
    update(): void {
        const { players } = this.source;
        for (const [viewer_id, viewer] of this.viewers) {
            const me = players.get(viewer_id);
            const view = viewer.client.view;
            if (me === undefined || view === undefined) {
                continue;
            }
            const at = this.source.positionOf(me);
            for (const [other_id, other] of players) {
                if (other_id === viewer_id) {
                    continue;
                }
                const other_at = this.source.positionOf(other);
                const current = viewer.levels.get(other_id) ?? LEVEL.FAR;
                const next = nextLevel(current, Math.hypot(other_at.x - at.x, other_at.z - at.z));
                if (next !== current) {
                    this.moveLevel(view, other, current, next, () => this.syncPlayer(other));
                    viewer.levels.set(other_id, next);
                }
            }
            this.updateCars(viewer, view, me, at);
        }
    }

    private updateCars(viewer: Viewer, view: StateView, me: Player, at: { x: number; z: number }): void {
        const arena = RIDES[RIDE_ID.CRAZY_BUMP];
        const distance = Math.hypot(arena.x - at.x, arena.z - at.z) - ARENA_REACH;
        // 탄 사람은 항상 가까움
        const next = me.ride_id === RIDE_ID.CRAZY_BUMP ? LEVEL.NEAR : nextLevel(viewer.cars_level, distance);
        if (next === viewer.cars_level) {
            return;
        }
        for (const car of this.source.cars) {
            this.moveLevel(view, car, viewer.cars_level, next, () => this.syncCar(car));
        }
        viewer.cars_level = next;
    }

    // 구간 이동 — 바깥 구간으로 나갈 때는 그 구간 값을 먼저 지금 값으로 맞춤 (표시가 옛 자리로 튀지 않게)
    private moveLevel(view: StateView, target: Player | CrazyBumpCar, from: Level, to: Level, syncNow: () => void): void {
        if (to < from) {
            syncNow();
        }
        const from_tag = tagOf(from);
        const to_tag = tagOf(to);
        if (from_tag !== null) {
            view.remove(target, from_tag);
        }
        if (to_tag !== null) {
            view.add(target, to_tag);
        }
    }

    // far=false: 중간 위치(mid_*), far=true: 거친 위치(far_*)
    private syncAll(far: boolean): void {
        const prefix = far ? "far" : "mid";
        for (const player of this.source.players.values()) {
            copyPose(player, prefix, "rot_y", false);
        }
        for (const car of this.source.cars) {
            copyPose(car, prefix, "heading", false);
        }
    }

    // 바깥 구간으로 나갈 때 — 중간·거친 위치를 모두 지금 값으로
    private syncPlayer(player: Player): void {
        copyPose(player, "mid", "rot_y", true);
        copyPose(player, "far", "rot_y", true);
    }

    private syncCar(car: CrazyBumpCar): void {
        copyPose(car, "mid", "heading", true);
        copyPose(car, "far", "heading", true);
    }
}
