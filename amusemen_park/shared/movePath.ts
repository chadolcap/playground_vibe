// 클릭 이동 경로의 위치 계산 — 서버·클라이언트 공용 (놀이기구처럼 방 시각의 순수 함수)
// 경로·속도·출발 시각만 주고받고, 걷는 중의 위치는 각자 이 함수로 계산하므로 걷는 동안 전송이 없음
// path: [x0, z0, x1, z1, ...] (첫 점 = 출발 위치, 마지막 점 = 목적지)

export interface PathSample {
    x: number;
    z: number;
    // 진행 방향 (rot_y 와 같은 기준: atan2(dx, dz))
    heading: number;
    // 목적지에 도착했는지
    done: boolean;
}

// 출발 후 elapsed_seconds 가 지났을 때의 위치 (출발 전이면 출발 위치, 다 걸었으면 목적지)
export function samplePath(path: ArrayLike<number>, speed: number, elapsed_seconds: number): PathSample {
    let left = Math.max(speed, 0) * Math.max(elapsed_seconds, 0);
    let heading = 0;
    for (let index = 2; index + 1 < path.length; index += 2) {
        const from_x = path[index - 2];
        const from_z = path[index - 1];
        const dx = path[index] - from_x;
        const dz = path[index + 1] - from_z;
        const length = Math.hypot(dx, dz);
        if (length === 0) {
            continue;
        }
        heading = Math.atan2(dx, dz);
        if (left < length) {
            const ratio = left / length;
            return { x: from_x + dx * ratio, z: from_z + dz * ratio, heading, done: false };
        }
        left -= length;
    }
    return { x: path[path.length - 2] ?? 0, z: path[path.length - 1] ?? 0, heading, done: true };
}
