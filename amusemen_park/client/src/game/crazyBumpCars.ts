// CRAZY BUMP — 서버 물리 위치를 받아 부드럽게 표시, 탑승 중 조종 입력 전송, 충돌 연출(효과·흔들림)
import * as THREE from "three";
import { Callbacks, type Room } from "@colyseus/sdk";
import { AOI_RULE, CRAZY_BUMP, CRAZY_BUMP_WALL, CLIENT_MESSAGE, RIDE_ID, SERVER_MESSAGE, type CrazyBumpHit, type CrazyBumpInputPayload } from "@shared";
import type { MoveInput } from "../controls/keyboardInput";
import { isCrazyBumpCarModel, type CrazyBumpCarPose } from "../world/rides/crazyBump";
import type { ParkWorld } from "../world/parkWorld";
import { createImpactEffects } from "./impactEffects";

// 정확한 위치(x·z·heading)는 경기장 가까이 있거나 탄 사람만, 중간 거리는 mid_*, 나머지는 거친 위치(far_*) — 관심 영역 shared AOI_RULE
interface CarState {
    x?: number;
    z?: number;
    heading?: number;
    mid_x?: number;
    mid_z?: number;
    mid_heading?: number;
    far_x: number;
    far_z: number;
    far_heading: number;
}

interface Snapshot extends CrazyBumpCarPose {
    time: number;
}

interface StateCallbacks {
    onAdd(property: string, handler: (value: CarState, key: number) => void, immediate?: boolean): () => void;
    onChange(instance: object, handler: () => void): () => void;
}

// 다른 플레이어와 같은 방식: 서버 패치(50ms)의 2배만큼 과거를 보간해 그림
const INTERPOLATION_DELAY_MS = 100;
const MAX_SNAPSHOTS = 10;
// 중간·거친 위치의 보간 지연 — 갱신 간격만큼 더 과거를 그림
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

function sourceOf(car: CarState): PoseSource {
    return car.x !== undefined ? "near" : car.mid_x !== undefined ? "mid" : "far";
}

function poseOf(car: CarState): CrazyBumpCarPose {
    if (car.x !== undefined) {
        return { x: car.x, z: car.z ?? car.far_z, heading: car.heading ?? car.far_heading };
    }
    if (car.mid_x !== undefined) {
        return { x: car.mid_x, z: car.mid_z ?? car.far_z, heading: car.mid_heading ?? car.far_heading };
    }
    return { x: car.far_x, z: car.far_z, heading: car.far_heading };
}

export interface CrazyBumpCars {
    // 매 프레임 (기구 갱신 직후, 좌석에 앉히기 전에)
    update(): void;
    // CRAZY BUMP 탑승 중일 때 조종 입력 전송 (my_seat = 내 좌석 번호, 아니면 null)
    drive(inputs: readonly MoveInput[], my_seat: number | null, delta: number): void;
    // 내 차의 현재 진행 방향 (카메라를 차 뒤로 맞추는 데 사용)
    headingOf(seat_index: number): number | null;
    dispose(): void;
}

export interface CrazyBumpCarsOptions {
    world: ParkWorld;
    room: Room;
    // 내 차가 부딪혔을 때 (화면 흔들림 등)
    onMyHit: (strength: number) => void;
    getMySeat: () => number | null;
    // 모든 충돌 (효과음용): 부딪힌 지점 월드 좌표, 내 차가 포함됐는지
    onAnyHit?: (strength: number, point: THREE.Vector3, is_mine: boolean) => void;
}

function lerpAngle(from: number, to: number, ratio: number): number {
    return from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * ratio;
}

export function createCrazyBumpCars(options: CrazyBumpCarsOptions): CrazyBumpCars {
    const { world, room, onMyHit, getMySeat } = options;
    const model = world.rides.get(RIDE_ID.CRAZY_BUMP);
    const callbacks = Callbacks.get(room) as unknown as StateCallbacks;
    const histories: Snapshot[][] = [];
    const poses: CrazyBumpCarPose[] = [];
    const cars: CarState[] = [];
    // 차마다 지금 쓰는 위치 출처 (정확·중간·거친)
    const sources: PoseSource[] = [];

    // 위치 출처가 바뀌면 보간 지연이 달라지므로, 지금 그려진 자세 하나로 다시 시작
    function followSource(index: number): void {
        const source = sourceOf(cars[index]);
        if (source === sources[index]) {
            return;
        }
        sources[index] = source;
        histories[index] = [{ time: performance.now() - DELAY_MS[source], ...poses[index] }];
    }
    const stops: (() => void)[] = [];
    const effects = createImpactEffects(world.scene);
    const hit_point = new THREE.Vector3();

    const stop_add = callbacks.onAdd("crazy_bump_cars", (car, index) => {
        cars[index] = car;
        sources[index] = sourceOf(car);
        histories[index] = [{ time: performance.now(), ...poseOf(car) }];
        poses[index] = poseOf(car);
        stops.push(callbacks.onChange(car, () => {
            followSource(index);
            const history = histories[index];
            const now = performance.now();
            // 오래 멈춰 있다가 온 첫 위치: 마지막 자세를 한 간격 전 시각에 한 번 더 넣어 한 번에 튀지 않게
            const last = history[history.length - 1];
            const interval = UPDATE_INTERVAL_MS[sources[index]];
            if (last !== undefined && now - last.time > interval * 1.5) {
                history.push({ ...last, time: now - interval });
            }
            history.push({ time: now, ...poseOf(car) });
            if (history.length > MAX_SNAPSHOTS) {
                history.shift();
            }
        }));
    }, true);

    // 충돌: 모든 사람 화면에 충돌 효과 + 두 차가 튀어 오름, 내 차면 화면 흔들림
    const stop_hit = room.onMessage(SERVER_MESSAGE.CRAZY_BUMP_HIT, (hit: CrazyBumpHit) => {
        if (!isCrazyBumpCarModel(model)) {
            return;
        }
        model.bump(hit.car_a, hit.strength);
        if (hit.car_b !== CRAZY_BUMP_WALL) {
            model.bump(hit.car_b, hit.strength);
        }
        hit_point.set(hit.x, 1, hit.z);
        model.root.localToWorld(hit_point);
        effects.spawn(hit_point, hit.strength);
        const my_seat = getMySeat();
        const is_mine = my_seat !== null && (hit.car_a === my_seat || hit.car_b === my_seat);
        if (is_mine) {
            onMyHit(hit.strength);
        }
        options.onAnyHit?.(hit.strength, hit_point, is_mine);
    });

    let input_elapsed = 0;
    let last_sent: CrazyBumpInputPayload | null = null;
    let last_sent_time = 0;

    return {
        update() {
            effects.update();
            if (!isCrazyBumpCarModel(model) || histories.length === 0) {
                return;
            }
            const now = performance.now();
            histories.forEach((_history, index) => {
                followSource(index);
                const history = histories[index];
                const render_time = now - DELAY_MS[sources[index]];
                const pose = poses[index];
                const newest = history[history.length - 1];
                if (render_time >= newest.time) {
                    Object.assign(pose, newest);
                    return;
                }
                for (let order = history.length - 1; order > 0; order -= 1) {
                    const older = history[order - 1];
                    const newer = history[order];
                    if (render_time >= older.time) {
                        const ratio = (render_time - older.time) / Math.max(newer.time - older.time, 1);
                        pose.x = THREE.MathUtils.lerp(older.x, newer.x, ratio);
                        pose.z = THREE.MathUtils.lerp(older.z, newer.z, ratio);
                        pose.heading = lerpAngle(older.heading, newer.heading, ratio);
                        return;
                    }
                }
                Object.assign(pose, history[0]);
            });
            model.applyCarPoses(poses);
        },
        drive(inputs, my_seat, delta) {
            if (my_seat === null) {
                last_sent = null;
                return;
            }
            input_elapsed += delta;
            if (input_elapsed < 1 / CRAZY_BUMP.INPUT_RATE) {
                return;
            }
            input_elapsed = 0;
            let throttle = 0;
            let steer = 0;
            for (const input of inputs) {
                // 위(W·↑) = 앞으로, 오른쪽(D·→) = 오른쪽으로 핸들
                throttle += input.y;
                steer += input.x;
            }
            const payload: CrazyBumpInputPayload = { throttle: THREE.MathUtils.clamp(throttle, -1, 1), steer: THREE.MathUtils.clamp(steer, -1, 1) };
            const now = performance.now() / 1000;
            const changed = last_sent === null || payload.throttle !== last_sent.throttle || payload.steer !== last_sent.steer;
            // 값이 바뀌었거나, 서버 입력 유효시간이 지나기 전에 한 번씩 다시 보냄
            if (changed || now - last_sent_time > CRAZY_BUMP.INPUT_TIMEOUT / 2) {
                room.send(CLIENT_MESSAGE.CRAZY_BUMP_INPUT, payload);
                last_sent = payload;
                last_sent_time = now;
            }
        },
        headingOf(seat_index) {
            const pose = poses[seat_index];
            if (pose === undefined || !isCrazyBumpCarModel(model)) {
                return null;
            }
            return pose.heading + model.root.rotation.y;
        },
        dispose() {
            stop_add();
            stop_hit();
            for (const stop of stops) {
                stop();
            }
            effects.dispose();
        },
    };
}
