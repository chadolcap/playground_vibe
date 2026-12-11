// 다른 플레이어 표시 — 서버 상태(players)의 추가·삭제·변경을 받아 오리를 만들고 부드럽게 움직임, 채팅은 머리 위 말풍선
import * as THREE from "three";
import { Callbacks, type Room } from "@colyseus/sdk";
import { AOI_RULE, PLAYER_ANIM, SERVER_MESSAGE, samplePath, snackKindLeft, type ChatSay, type PlayerAnim } from "@shared";
import { createDuckAvatar, type DuckAvatar } from "../character/duckAvatar";
import type { ParkWorld } from "../world/parkWorld";
import { placeOnSeat } from "./seatPlacement";

// 서버 상태 Player 스키마 중 화면에 필요한 필드 (클라이언트에는 스키마 클래스가 없어 구조로 읽음)
interface PlayerState {
    session_id: string;
    name: string;
    color: string;
    // 정확한 위치·방향 — 서버가 가깝다고 본 플레이어만 옴 (먼 플레이어는 undefined, 관심 영역 shared AOI_RULE)
    x?: number;
    z?: number;
    rot_y?: number;
    // 중간 위치·방향 — 중간 거리 플레이어만 옴, 초당 AOI_RULE.MID_RATE 회 (바뀐 경우에만)
    mid_x?: number;
    mid_z?: number;
    mid_rot_y?: number;
    // 거친 위치·방향 — 모두가 받음, 초당 AOI_RULE.FAR_RATE 회 (바뀐 경우에만)
    far_x: number;
    far_z: number;
    far_rot_y: number;
    anim: string;
    ride_id: string;
    seat_index: number;
    connected: boolean;
    // 들고 있는 간식 종류·색("" = 없음)과 사라지는 방 시각(ms)
    snack_kind: string;
    snack_color: string;
    snack_until: number;
    // 쓰고 있는 머리띠 ID ("" = 없음)
    headband: string;
    // 클릭 이동 경로 [x0, z0, x1, z1, ...] (빈 배열 = 걷는 중 아님)·빠르기·출발 방 시각(ms)
    path?: ArrayLike<number> & Iterable<number>;
    path_speed?: number;
    path_start?: number;
}

// 클라이언트에는 서버 스키마 클래스가 없어 상태 타입을 추론할 수 없으므로,
// 실제 사용하는 콜백만 느슨한 타입으로 선언해 사용 (런타임 동작은 Colyseus Callbacks 그대로)
interface StateCallbacks {
    onAdd(property: string, handler: (value: PlayerState, key: string) => void, immediate?: boolean): () => void;
    onRemove(property: string, handler: (value: PlayerState, key: string) => void): () => void;
    onChange(instance: object, handler: () => void): () => void;
}

interface Snapshot {
    // 받은 시각 (performance.now, ms)
    time: number;
    x: number;
    z: number;
    rot_y: number;
}

interface RemotePlayer {
    state: PlayerState;
    avatar: DuckAvatar;
    snapshots: Snapshot[];
    stop_listening: () => void;
    // 받은 경로를 일반 배열로 바꿔 둔 것 (출발 시각이 같으면 다시 만들지 않음)
    path_cache: { start: number; points: number[] } | null;
    // 지금 쓰는 위치 출처 (정확·중간·거친)
    source: PoseSource;
}

// 보간 지연: 이만큼 과거 시점을 그려서 항상 앞뒤 스냅샷 사이를 이어 그림 (서버 패치 50ms 의 2배)
const INTERPOLATION_DELAY_MS = 100;
// 중간·먼 플레이어의 보간 지연 — 갱신 간격만큼 더 과거를 그려 드문드문 오는 위치 사이를 이어 그림
const DELAY_MS = {
    near: INTERPOLATION_DELAY_MS,
    mid: 1000 / AOI_RULE.MID_RATE + INTERPOLATION_DELAY_MS,
    far: 1000 / AOI_RULE.FAR_RATE + INTERPOLATION_DELAY_MS,
} as const;
type PoseSource = keyof typeof DELAY_MS;
// 출처별 서버 갱신 간격 — 이보다 오래 소식이 없다가 새 위치가 오면, 멈춰 있다가 한 간격 전에 출발한 것으로 봄
const UPDATE_INTERVAL_MS: Record<PoseSource, number> = {
    near: 50,
    mid: 1000 / AOI_RULE.MID_RATE,
    far: 1000 / AOI_RULE.FAR_RATE,
};

// 받은 필드로 위치 출처와 자세를 고름 (서버가 구간별로 한 가지만 보냄 — 정확 > 중간 > 거친)
function poseOf(state: PlayerState): { source: PoseSource; x: number; z: number; rot_y: number } {
    if (state.x !== undefined) {
        return { source: "near", x: state.x, z: state.z ?? state.far_z, rot_y: state.rot_y ?? state.far_rot_y };
    }
    if (state.mid_x !== undefined) {
        return { source: "mid", x: state.mid_x, z: state.mid_z ?? state.far_z, rot_y: state.mid_rot_y ?? state.far_rot_y };
    }
    return { source: "far", x: state.far_x, z: state.far_z, rot_y: state.far_rot_y };
}
const MAX_SNAPSHOTS = 12;
// 클릭 이동 중 몸을 진행 방향으로 돌리는 빠르기 (localPlayer 의 TURN_RATE 와 같게)
const TURN_RATE = 12;

export interface RemotePlayers {
    readonly count: number;
    // 화면에 그려진 다른 오리들의 현재 위치 (미니맵용)
    positions(): { x: number; z: number }[];
    // room_time_ms: 방 시각(ms) — 들고 있는 솜사탕의 남은 양 계산용
    update(time: number, delta: number, room_time_ms: number): void;
    dispose(): void;
}

function lerpAngle(from: number, to: number, ratio: number): number {
    return from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * ratio;
}

const KNOWN_ANIMS: readonly string[] = Object.values(PLAYER_ANIM);

// 모르는 값(새 버전 서버 등)은 서 있기로
function toAnim(value: string): PlayerAnim {
    return KNOWN_ANIMS.includes(value) ? (value as PlayerAnim) : PLAYER_ANIM.IDLE;
}

// 걷고 있는 클릭 이동 경로 (없으면 null)
function readPath(remote: RemotePlayer): number[] | null {
    const { path, path_start = 0 } = remote.state;
    if (path === undefined || path.length < 4) {
        remote.path_cache = null;
        return null;
    }
    if (remote.path_cache === null || remote.path_cache.start !== path_start || remote.path_cache.points.length !== path.length) {
        remote.path_cache = { start: path_start, points: Array.from(path) };
    }
    return remote.path_cache.points;
}

function delayOf(remote: RemotePlayer): number {
    return DELAY_MS[remote.source];
}

// 위치 출처(정확·중간·거친)가 바뀌면 보간 지연이 달라지므로, 지금 그려진 자리 하나로 스냅샷을 다시 시작 (되감기·순간이동 방지)
function followSource(remote: RemotePlayer): void {
    const source = poseOf(remote.state).source;
    if (source === remote.source) {
        return;
    }
    remote.source = source;
    const { position, rotation } = remote.avatar.root;
    remote.snapshots = [{ time: performance.now() - delayOf(remote), x: position.x, z: position.z, rot_y: rotation.y }];
}

function pushSnapshot(remote: RemotePlayer): void {
    followSource(remote);
    const pose = poseOf(remote.state);
    const now = performance.now();
    // 오래 멈춰 있다가 온 첫 위치: 마지막 위치를 한 간격 전 시각에 한 번 더 넣어, 멈춘 시간 전체에 걸쳐 나눠 그리며 한 번에 튀는 것을 막음
    const last = remote.snapshots[remote.snapshots.length - 1];
    const interval = UPDATE_INTERVAL_MS[remote.source];
    if (last !== undefined && now - last.time > interval * 1.5) {
        remote.snapshots.push({ ...last, time: now - interval });
    }
    remote.snapshots.push({ time: now, x: pose.x, z: pose.z, rot_y: pose.rot_y });
    if (remote.snapshots.length > MAX_SNAPSHOTS) {
        remote.snapshots.shift();
    }
}

// render_time 시점의 위치를 앞뒤 스냅샷 사이에서 선형 보간 (범위 밖이면 가장 가까운 스냅샷)
function sampleSnapshots(snapshots: readonly Snapshot[], render_time: number, out: Snapshot): void {
    const first = snapshots[0];
    const last = snapshots[snapshots.length - 1];
    if (render_time <= first.time) {
        Object.assign(out, first);
        return;
    }
    if (render_time >= last.time) {
        Object.assign(out, last);
        return;
    }
    for (let index = snapshots.length - 1; index > 0; index -= 1) {
        const older = snapshots[index - 1];
        const newer = snapshots[index];
        if (render_time >= older.time) {
            const ratio = (render_time - older.time) / Math.max(newer.time - older.time, 1);
            out.x = THREE.MathUtils.lerp(older.x, newer.x, ratio);
            out.z = THREE.MathUtils.lerp(older.z, newer.z, ratio);
            out.rot_y = lerpAngle(older.rot_y, newer.rot_y, ratio);
            return;
        }
    }
}

export function createRemotePlayers(world: ParkWorld, room: Room): RemotePlayers {
    const remotes = new Map<string, RemotePlayer>();
    const callbacks = Callbacks.get(room) as unknown as StateCallbacks;
    const sample: Snapshot = { time: 0, x: 0, z: 0, rot_y: 0 };
    const previous_position = new THREE.Vector3();

    function addPlayer(state: PlayerState, session_id: string): void {
        // 내 오리는 playSession 이 직접 그림
        if (session_id === room.sessionId || remotes.has(session_id)) {
            return;
        }
        const avatar = createDuckAvatar({ name: state.name, color: state.color });
        const pose = poseOf(state);
        avatar.root.position.set(pose.x, 0, pose.z);
        avatar.root.rotation.y = pose.rot_y;
        world.scene.add(avatar.root);
        const remote: RemotePlayer = { state, avatar, snapshots: [], stop_listening: () => undefined, path_cache: null, source: pose.source };
        pushSnapshot(remote);
        // 이 플레이어의 필드가 바뀐 패치마다 스냅샷 저장
        remote.stop_listening = callbacks.onChange(state, () => pushSnapshot(remote));
        remotes.set(session_id, remote);
    }

    function removePlayer(session_id: string): void {
        const remote = remotes.get(session_id);
        if (remote !== undefined) {
            remote.stop_listening();
            remote.avatar.dispose();
            remotes.delete(session_id);
        }
    }

    // immediate=true: 이미 방에 있던 플레이어도 바로 추가
    const stop_add = callbacks.onAdd("players", (state, session_id) => addPlayer(state, session_id), true);
    const stop_remove = callbacks.onRemove("players", (_state, session_id) => removePlayer(session_id));
    const stop_chat = room.onMessage(SERVER_MESSAGE.CHAT_SAY, (say: ChatSay) => remotes.get(say.session_id)?.avatar.say(say.text));

    return {
        get count() {
            return remotes.size;
        },
        positions() {
            return [...remotes.values()].map(({ avatar }) => ({ x: avatar.root.position.x, z: avatar.root.position.z }));
        },
        update(time, delta, room_time_ms) {
            const now = performance.now();
            for (const remote of remotes.values()) {
                const { avatar, state } = remote;
                followSource(remote);
                const render_time = now - delayOf(remote);
                avatar.setSnack(state.snack_kind ?? "", state.snack_color ?? "", snackKindLeft(state.snack_kind ?? "", state.snack_until ?? 0, room_time_ms));
                avatar.setHeadband(state.headband ?? "");
                // 재접속 대기 중(connected=false)인 오리도 자리를 지키고 있으므로 그대로 표시
                // 탑승 중이면 좌석에 앉힘
                if (state.ride_id !== "" && placeOnSeat(avatar, world, state.ride_id, state.seat_index)) {
                    avatar.anim = PLAYER_ANIM.SIT;
                    avatar.speed = 0;
                    avatar.update(delta, time);
                    continue;
                }
                previous_position.copy(avatar.root.position);
                const path = readPath(remote);
                if (path !== null) {
                    // 클릭 이동 중 — 경로·빠르기·출발 시각으로 지금 위치를 계산 (걷는 동안 서버 패치 없음)
                    const walk = samplePath(path, state.path_speed ?? 0, (room_time_ms - INTERPOLATION_DELAY_MS - (state.path_start ?? 0)) / 1000);
                    const rot_y = lerpAngle(avatar.root.rotation.y, walk.heading, 1 - Math.exp(-TURN_RATE * delta));
                    avatar.root.rotation.set(0, rot_y, 0);
                    avatar.root.position.set(walk.x, 0, walk.z);
                    // 경로가 끝나 위치 패치가 오면 이 자리에서부터 이어 그리도록 스냅샷을 지금 위치 하나로
                    remote.snapshots = [{ time: render_time, x: walk.x, z: walk.z, rot_y }];
                    avatar.anim = walk.done ? PLAYER_ANIM.IDLE : toAnim(state.anim);
                    avatar.speed = walk.done ? 0 : (state.path_speed ?? 0);
                    avatar.update(delta, time);
                    continue;
                }
                sampleSnapshots(remote.snapshots, render_time, sample);
                // 좌석에서 내려온 직후 기울어진 자세를 바로잡음
                avatar.root.rotation.set(0, sample.rot_y, 0);
                avatar.root.position.set(sample.x, 0, sample.z);
                avatar.anim = toAnim(state.anim);
                avatar.speed = delta > 0 ? previous_position.distanceTo(avatar.root.position) / delta : 0;
                avatar.update(delta, time);
            }
        },
        dispose() {
            stop_add();
            stop_remove();
            stop_chat();
            for (const session_id of [...remotes.keys()]) {
                removePlayer(session_id);
            }
        },
    };
}
