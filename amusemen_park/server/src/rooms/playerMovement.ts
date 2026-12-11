// 플레이어 이동 처리 — 위치 전송(MOVE)·클릭 이동 경로(MOVE_PATH) 검사와 이동 검사 기준점 관리 (ParkRoom 에서 분리)
// 클릭 이동 중에는 상태가 바뀌지 않으므로 패치가 나가지 않음 (각 클라이언트가 shared/movePath.ts samplePath 로 위치 계산)
import { ArraySchema } from "@colyseus/schema";
import { PLAYER_ANIM, samplePath, type MoveCorrection } from "@shared";
import { checkMove, createBaseline, parseMovePathPayload, type MoveBaseline } from "../logic/movement";
import type { Player } from "../schema/ParkState";

export class PlayerMovement {
    private readonly baselines = new Map<string, MoveBaseline>();
    // 이동 검사용 서버 시각(ms)
    private readonly clockMs: () => number;
    // 방 시각(ms) — 경로 출발 시각의 기준 (클라이언트가 TIME_SYNC 로 맞추는 시각)
    private readonly roomMs: () => number;

    constructor(clock_ms: () => number, room_ms: () => number) {
        this.clockMs = clock_ms;
        this.roomMs = room_ms;
    }

    // 새 기준점 (입장·하차·재접속 시)
    reset(session_id: string, x: number, z: number): void {
        this.baselines.set(session_id, createBaseline(x, z, this.clockMs()));
    }

    remove(session_id: string): void {
        this.baselines.delete(session_id);
    }

    // MOVE — 거부되면 되돌릴 위치(서버가 인정한 마지막 위치), 통과하면 null
    applyMove(player: Player, payload: unknown): MoveCorrection | null {
        // 클릭 이동 중이었으면(도착·직접 조작으로 멈춤) 지금 위치에서 경로를 끝내고 그 자리부터 검사
        this.settle(player);
        const result = this.check(player, payload);
        if (result === null || !result.ok) {
            return result === null ? null : { x: player.x, z: player.z };
        }
        player.x = result.payload.x;
        player.z = result.payload.z;
        player.rot_y = result.payload.rot_y;
        player.anim = result.payload.anim;
        return null;
    }

    // MOVE_PATH — 출발 위치만 MOVE 와 같은 규칙으로 검사하고, 출발 시각은 서버 방 시각으로 정함 (클라이언트 시각은 믿지 않음)
    applyPath(player: Player, payload: unknown): MoveCorrection | null {
        this.settle(player);
        const parsed = parseMovePathPayload(payload);
        const start = parsed === null ? null : samplePath(parsed.path, parsed.speed, 0);
        const result = this.check(player, start === null ? null : { x: start.x, z: start.z, rot_y: start.heading, anim: PLAYER_ANIM.WALK });
        if (result === null || parsed === null || !result.ok) {
            return result === null ? null : { x: player.x, z: player.z };
        }
        player.x = result.payload.x;
        player.z = result.payload.z;
        player.rot_y = result.payload.rot_y;
        player.anim = PLAYER_ANIM.WALK;
        player.path = new ArraySchema<number>(...parsed.path);
        player.path_speed = parsed.speed;
        player.path_start = this.roomMs();
        // 중간·먼 클라이언트의 위치도 출발 위치로 (경로가 끝난 뒤 옛 자리로 튀지 않게)
        player.mid_x = player.far_x = player.x;
        player.mid_z = player.far_z = player.z;
        return null;
    }

    // 지금 위치 — 클릭 이동 중이면 경로에서 계산 (상태는 바꾸지 않음, 거리 판정용)
    positionOf(player: Player): { x: number; z: number } {
        return player.path.length < 4 ? player : this.sample(player);
    }

    // 클릭 이동을 끝냄 — 지금 위치를 x·z 로 확정하고 경로를 비움, 이동 검사 기준점도 그 자리로
    settle(player: Player): void {
        if (player.path.length === 0) {
            return;
        }
        const sample = this.sample(player);
        player.x = sample.x;
        player.z = sample.z;
        player.rot_y = sample.heading;
        player.mid_x = player.far_x = sample.x;
        player.mid_z = player.far_z = sample.z;
        player.mid_rot_y = player.far_rot_y = sample.heading;
        player.path.clear();
        this.reset(player.session_id, sample.x, sample.z);
    }

    private sample(player: Player): ReturnType<typeof samplePath> {
        return samplePath(player.path, player.path_speed, (this.roomMs() - player.path_start) / 1000);
    }

    // 기준점에서 이번 위치까지 검사하고 기준점을 갱신 (기준점이 없으면 null)
    private check(player: Player, payload: unknown): ReturnType<typeof checkMove> | null {
        const baseline = this.baselines.get(player.session_id);
        if (baseline === undefined) {
            return null;
        }
        const result = checkMove(baseline, payload, this.clockMs());
        this.baselines.set(player.session_id, result.baseline);
        return result;
    }
}
