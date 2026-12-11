// 서버·클라이언트가 함께 쓰는 통신 상수
// 메시지 type 이름을 변경하면 doc/놀이동산_온라인.xlsx 도 함께 갱신할 것

// Colyseus 방 이름
export const ROOM_NAME = "park";

// 방 하나의 최대 인원 — 가득 차면 joinOrCreate 가 새 방(다음 번호)을 만든다
export const ROOM_MAX_CLIENTS = 50;

// 클라이언트 → 서버 메시지 type
// [요청] 표시는 room.request() 로 보내고 응답(또는 ERROR_CODE 오류)을 받는 요청/응답 방식
export const CLIENT_MESSAGE = {
    // [요청] 입장한 방 정보 조회 → RoomInfo
    ROOM_INFO: "room_info",
    // [요청] 방 시각 조회 → TimeSyncResult (놀이기구 움직임을 모든 클라이언트가 같은 시각으로 맞추는 데 사용)
    TIME_SYNC: "time_sync",
    // 내 위치 전송 (응답 없음, 잘못된 이동이면 서버가 MOVE_CORRECTION 전송) — MovePayload
    MOVE: "move",
    // 클릭 이동 경로 전송 (응답 없음) — 걷는 동안에는 MOVE 를 보내지 않고, 위치는 방 시각으로 계산 (shared/movePath.ts) — MovePathPayload
    MOVE_PATH: "move_path",
    // [요청] 놀이기구 탑승 — RideBoardPayload → RideBoardResult
    RIDE_BOARD: "ride_board",
    // [요청] 놀이기구 하차 — (payload 없음) → RideLeaveResult
    RIDE_LEAVE: "ride_leave",
    // [요청] NPC 대화 — NpcTalkPayload → NpcTalkResult
    NPC_TALK: "npc_talk",
    // CRAZY BUMP 조종 입력 (응답 없음, CRAZY BUMP 탑승 중에만) — CrazyBumpInputPayload
    CRAZY_BUMP_INPUT: "crazy_bump_input",
    // [요청] 솜사탕 수레에서 솜사탕 받기 — (payload 없음) → CottonCandyResult
    COTTON_CANDY_TAKE: "cotton_candy_take",
    // [요청] 츄러스 수레에서 츄러스 받기 — (payload 없음) → ChurrosResult
    CHURROS_TAKE: "churros_take",
    // [요청] 머리띠 판매점에서 머리띠 고르기·벗기 — HeadbandSelectPayload → HeadbandSelectResult
    HEADBAND_SELECT: "headband_select",
    // [요청] 채팅 — 머리 위 말풍선으로 다른 사람에게 보임 (규칙 shared/chat.ts) — ChatPayload → ChatResult
    CHAT: "chat",
} as const;

// 서버 → 클라이언트 메시지 type
export const SERVER_MESSAGE = {
    // 이동이 거부되었을 때 서버가 인정한 위치로 되돌림 — MoveCorrection
    MOVE_CORRECTION: "move_correction",
    // CRAZY BUMP끼리(또는 벽과) 세게 부딪힘 — 방 전체에 알림 (충돌 효과·흔들림 연출) — CrazyBumpHit
    CRAZY_BUMP_HIT: "crazy_bump_hit",
    // 다른 플레이어가 채팅함 — 보낸 사람을 뺀 방 전체에 알림 (머리 위 말풍선) — ChatSay
    CHAT_SAY: "chat_say",
} as const;

// 오류 코드 (입장 거부 사유, 요청 실패 사유)
export const ERROR_CODE = {
    INVALID_NAME: "invalid_name",
    DUPLICATE_NAME: "duplicate_name",
    ROOM_FULL: "room_full",
    INVALID_PAYLOAD: "invalid_payload",
    UNKNOWN_RIDE: "unknown_ride",
    RIDE_FULL: "ride_full",
    RIDE_TOO_FAR: "ride_too_far",
    ALREADY_RIDING: "already_riding",
    NOT_RIDING: "not_riding",
    INVALID_MOVE: "invalid_move",
    UNKNOWN_NPC: "unknown_npc",
    NPC_TOO_FAR: "npc_too_far",
    UNKNOWN_CHOICE: "unknown_choice",
    CART_TOO_FAR: "cart_too_far",
    ALREADY_HAS_SNACK: "already_has_snack",
    SHOP_TOO_FAR: "shop_too_far",
    UNKNOWN_HEADBAND: "unknown_headband",
    INVALID_CHAT: "invalid_chat",
    CHAT_TOO_FAST: "chat_too_fast",
} as const;

// 플레이어 애니메이션 상태
// SIT = 기구 좌석에 앉음(서버가 정함), 나머지 동작은 캐릭터 동작 메뉴에서 골라 MOVE 로 보냄
export const PLAYER_ANIM = {
    IDLE: "idle",
    WALK: "walk",
    SIT: "sit",
    // 바닥에 앉기 (일어서거나 움직일 때까지 유지)
    SIT_GROUND: "sit_ground",
    // 손 흔들어 인사·점프·간식 먹기 (한 번 하고 idle 로 돌아감)
    WAVE: "wave",
    JUMP: "jump",
    EAT: "eat",
} as const;

// 좌석 점유 종류
export const SEAT_KIND = {
    EMPTY: "empty",
    NPC: "npc",
    PLAYER: "player",
} as const;

// 이동 규칙 (서버 검증과 클라이언트 이동 속도가 같은 값을 사용)
export const MOVE_RULE = {
    // 걷기 최대 속도 (월드 단위/초) — 다리 길이(엉덩이 0.31)로 걷기 동작의 디딤발이 미끄러지지 않는 빠르기
    MAX_SPEED: 1.8,
    // 달리기 속도 (Shift·조이스틱 끝까지) — 서버 이동 검증은 이 속도 기준
    RUN_SPEED: 3.6,
    // 네트워크 지연·프레임 흔들림을 감안한 서버 허용 배율
    SPEED_TOLERANCE: 1.5,
    // 클라이언트 위치 전송 주기 (Hz)
    SEND_RATE: 15,
} as const;

// ROOM_INFO 응답
export interface RoomInfo {
    // 사람이 읽는 방 번호 (1부터, 비어서 사라진 방 번호는 재사용)
    room_no: number;
    player_count: number;
    max_players: number;
}

// TIME_SYNC 응답
export interface TimeSyncResult {
    // 방이 만들어진 뒤 지난 시간 (ms) — 같은 방의 모든 클라이언트가 공유하는 기준 시각
    room_time: number;
}

export type PlayerAnim = (typeof PLAYER_ANIM)[keyof typeof PLAYER_ANIM];
export type SeatKind = (typeof SEAT_KIND)[keyof typeof SEAT_KIND];

// MOVE
export interface MovePayload {
    x: number;
    z: number;
    // Y축 회전(라디안)
    rot_y: number;
    anim: PlayerAnim;
}

// MOVE_PATH — path: [x0, z0, x1, z1, ...] (첫 점 = 출발 위치, 마지막 점 = 목적지), speed: 월드 단위/초
export interface MovePathPayload {
    path: number[];
    speed: number;
}

export const MOVE_PATH_RULE = {
    // 경로 꺾임점 최대 개수 (출발 위치 포함) — 넘으면 클라이언트는 MOVE 로 걸음
    MAX_POINTS: 64,
} as const;

// 관심 영역 — 거리 3구간: 가까움 = 매 패치(20Hz) 정확한 위치(x·z·rot_y, 차는 heading),
//   중간 = MID_RATE 로 중간 위치(mid_*), 먼 것 = FAR_RATE 로 거친 위치(far_*)
// 서버가 클라이언트별 StateView 에 구간별 태그로 넣음 → 그 구간이 아니면 해당 필드가 오지 않음
export const AOI_RULE = {
    // 이 거리(m) 안으로 들어오면 가까움
    NEAR_RADIUS: 30,
    // 이 거리(m) 안으로 들어오면 중간 (가까움이 아닐 때)
    MID_RADIUS: 60,
    // 각 반경보다 이만큼 더 멀어져야 바깥 구간으로 (경계에서 들락날락하며 깜빡이지 않게)
    LEAVE_MARGIN: 6,
    // 가까움 판정 주기 (Hz)
    UPDATE_RATE: 4,
    // 중간 위치(mid_*) 갱신 주기 (Hz) — 바뀐 경우에만 보냄
    MID_RATE: 5,
    // 먼 것의 거친 위치(far_*) 갱신 주기 (Hz) — 바뀐 경우에만 보냄 (테스트용으로 5초에 1회, 원래 1)
    FAR_RATE: 0.2,
} as const;

// MOVE_CORRECTION
export interface MoveCorrection {
    x: number;
    z: number;
}

// RIDE_BOARD
export interface RideBoardPayload {
    ride_id: string;
}

export interface RideBoardResult {
    ride_id: string;
    seat_index: number;
}

// RIDE_LEAVE — 하차 후 서 있게 되는 위치
export interface RideLeaveResult {
    x: number;
    z: number;
}

// NPC_TALK
export interface NpcTalkPayload {
    npc_id: string;
    choice_id: string;
}

export interface NpcTalkResult {
    npc_id: string;
    choice_id: string;
    text: string;
}

// COTTON_CANDY_TAKE — 받은 솜사탕 (플레이어 상태의 snack_color·snack_until 과 같은 값)
export interface CottonCandyResult {
    color: string;
    // 솜사탕이 사라지는 방 시각(ms)
    until: number;
}

// HEADBAND_SELECT — headband_id: 머리띠 ID (shared/headband.ts HEADBAND_LIST), "" = 벗기
export interface HeadbandSelectPayload {
    headband_id: string;
}

// 쓰고 있는 머리띠 (플레이어 상태의 headband 와 같은 값)
export interface HeadbandSelectResult {
    headband_id: string;
}

// CHURROS_TAKE — 받은 츄러스 (플레이어 상태의 snack_kind·snack_until 과 같은 값)
export interface ChurrosResult {
    // 츄러스가 사라지는 방 시각(ms)
    until: number;
}

// CHAT — text: 보낼 글 (서버가 normalizeChat 으로 정리한 값을 돌려줌)
export interface ChatPayload {
    text: string;
}

export interface ChatResult {
    text: string;
}

// CHAT_SAY
export interface ChatSay {
    // 말한 플레이어 (players 맵의 키)
    session_id: string;
    text: string;
}

// CRAZY_BUMP_INPUT
export interface CrazyBumpInputPayload {
    // 앞(+1) / 뒤(-1)
    throttle: number;
    // 오른쪽(+1) / 왼쪽(-1)
    steer: number;
}

// CRAZY_BUMP_HIT
export interface CrazyBumpHit {
    // 부딪힌 차 번호 (= 좌석 번호), car_b 가 -1 이면 벽
    car_a: number;
    car_b: number;
    // 부딪힌 세기 (상대 속도)
    strength: number;
    // 부딪힌 지점 (CRAZY BUMP 로컬 좌표)
    x: number;
    z: number;
}

export type ClientMessageType = (typeof CLIENT_MESSAGE)[keyof typeof CLIENT_MESSAGE];
export type ServerMessageType = (typeof SERVER_MESSAGE)[keyof typeof SERVER_MESSAGE];
export type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE];
