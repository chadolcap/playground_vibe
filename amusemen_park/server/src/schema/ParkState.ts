// 놀이동산 방 상태 스키마 — Colyseus 가 변경분(patch)을 클라이언트에 자동 동기화
// 필드 이름·구조를 바꾸면 doc/놀이동산_온라인.xlsx 의 상태 동기화 항목도 함께 갱신할 것
import { schema, t, type SchemaType } from "@colyseus/schema";
import { PLAYER_ANIM, SEAT_KIND } from "@shared";

// 관심 영역 보기 태그 (rooms/interest.ts) — 구간마다 다른 태그로 넣어 그 구간 필드만 보이게
export const VIEW_TAG = {
    // 가까움: 정확한 위치 (매 패치)
    NEAR: 1,
    // 중간: 중간 위치 (AOI_RULE.MID_RATE)
    MID: 2,
} as const;

// 플레이어 (새끼 오리)
export const Player = schema({
    session_id: t.string(),
    name: t.string(),
    // 몸통 색 "#rrggbb" — 방 안에서 모두 다른 색
    color: t.string(),
    // x·z·rot_y 는 가까운 클라이언트에게만 매 패치 (view 태그 — 관심 영역 rooms/interest.ts, shared AOI_RULE)
    x: t.float32().view(VIEW_TAG.NEAR),
    y: t.float32(),
    z: t.float32().view(VIEW_TAG.NEAR),
    // Y축 회전(라디안)
    rot_y: t.float32().view(VIEW_TAG.NEAR),
    // 중간 거리 클라이언트용 위치·방향 — 서버가 AOI_RULE.MID_RATE 로 x·z·rot_y 를 복사 (바뀐 경우에만)
    mid_x: t.float32().view(VIEW_TAG.MID).default(0),
    mid_z: t.float32().view(VIEW_TAG.MID).default(0),
    mid_rot_y: t.float32().view(VIEW_TAG.MID).default(0),
    // 먼 클라이언트용 거친 위치·방향 — 서버가 AOI_RULE.FAR_RATE 로 x·z·rot_y 를 복사 (바뀐 경우에만)
    far_x: t.float32().default(0),
    far_z: t.float32().default(0),
    far_rot_y: t.float32().default(0),
    // idle / walk / sit
    anim: t.string().default(PLAYER_ANIM.IDLE),
    // 탑승 중인 기구 ID (탑승 안 함 = "")
    ride_id: t.string().default(""),
    // 탑승 좌석 번호 (탑승 안 함 = -1)
    seat_index: t.int8().default(-1),
    // 연결이 잠시 끊겨 재접속을 기다리는 중이면 false
    connected: t.boolean().default(true),
    // 들고 있는 간식 종류 (cotton_candy / churros, 없음 = "") — shared/snack.ts SNACK_KIND
    snack_kind: t.string().default(""),
    // 들고 있는 간식 색 (솜사탕은 4가지 중 무작위, 츄러스는 한 가지, 없음 = "")
    snack_color: t.string().default(""),
    // 솜사탕이 사라지는 방 시각(ms) — 클라이언트가 남은 양(크기)을 계산, 0 = 없음
    snack_until: t.float64().default(0),
    // 쓰고 있는 머리띠 ID (shared/headband.ts, 없음 = "")
    headband: t.string().default(""),
    // 클릭 이동 경로 [x0, z0, x1, z1, ...] (걷는 중이 아니면 빈 배열) — 걷는 중의 위치는 shared/movePath.ts samplePath 로 계산
    // 경로가 있는 동안 x·z 는 출발 위치 (도착·중단하면 그 자리로 갱신하고 경로를 비움)
    path: t.array("float32"),
    // 경로를 걷는 빠르기 (월드 단위/초)
    path_speed: t.float32().default(0),
    // 경로를 출발한 방 시각(ms)
    path_start: t.float64().default(0),
}, "Player");
export type Player = SchemaType<typeof Player>;

// 놀이기구 좌석 한 칸
export const Seat = schema({
    // empty / npc / player
    kind: t.string().default(SEAT_KIND.EMPTY),
    // NPC 면 npc_id, 플레이어면 session_id, 비어 있으면 ""
    occupant_id: t.string().default(""),
}, "Seat");
export type Seat = SchemaType<typeof Seat>;

// 놀이기구 (좌석 배치만 동기화 — 위치·운행 애니메이션은 클라이언트가 shared/rides.ts 기준으로 계산)
export const Ride = schema({
    id: t.string(),
    seats: t.array(Seat),
}, "Ride");
export type Ride = SchemaType<typeof Ride>;

// NPC 오리 — 기구 좌석에 앉아 있음
export const Npc = schema({
    // npc_1 형식 (머리 위 이름표에도 그대로 표시)
    id: t.string(),
    ride_id: t.string(),
    seat_index: t.int8(),
    color: t.string(),
}, "Npc");
export type Npc = SchemaType<typeof Npc>;

// CRAZY BUMP 한 대 (서버 물리 결과) — 좌표는 CRAZY BUMP 기구 로컬 좌표, 배열 순서 = 좌석 번호
export const CrazyBumpCar = schema({
    // x·z·heading 은 경기장 가까이 있거나 탄 클라이언트에게만 매 패치 (view 태그), 중간 거리는 mid_*, 나머지는 far_* (거친 위치)
    x: t.float32().view(VIEW_TAG.NEAR),
    z: t.float32().view(VIEW_TAG.NEAR),
    // 정면 방향 (라디안, 0 = +z)
    heading: t.float32().view(VIEW_TAG.NEAR),
    mid_x: t.float32().view(VIEW_TAG.MID).default(0),
    mid_z: t.float32().view(VIEW_TAG.MID).default(0),
    mid_heading: t.float32().view(VIEW_TAG.MID).default(0),
    far_x: t.float32().default(0),
    far_z: t.float32().default(0),
    far_heading: t.float32().default(0),
}, "CrazyBumpCar");
export type CrazyBumpCar = SchemaType<typeof CrazyBumpCar>;

export const ParkState = schema({
    // key = session_id
    players: t.map(Player),
    // key = ride_id
    rides: t.map(Ride),
    // key = npc_id
    npcs: t.map(Npc),
    // CRAZY BUMP 위치·방향 (index = 좌석 번호)
    crazy_bump_cars: t.array(CrazyBumpCar),
    // 게임장 게임별 참여 인원 (key = game_id, shared/arcade.ts GAME_LIST) — 게임기 이름표에 표시
    game_counts: t.map("uint16"),
}, "ParkState");
export type ParkState = SchemaType<typeof ParkState>;
