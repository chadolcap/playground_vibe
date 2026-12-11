// 통신 메시지 Schema 정의 — 방 이름별, 방향별, type 별 payload 모양 (codec 은 wireCodec.ts)
// 메시지·payload 를 추가하거나 바꾸면 여기와 doc/놀이동산_온라인.xlsx 를 함께 갱신할 것
// ⚠️ 필드 순서가 Schema 필드 번호가 되므로, 서버·클라이언트가 같은 파일을 쓰는 한 순서를 바꿔도 되지만 정의를 빠뜨리면 값이 버려진다
import { CLIENT_MESSAGE, ROOM_NAME, SERVER_MESSAGE } from "./messages";
import { GAME_ID, GAME_LIST, type GameId } from "./arcade";
import { wire, type WireField, type WireObject, type WireRoomSpec } from "./wireCodec";

const { str, num, obj, arr, map, opt } = wire;

// payload 없음 (0바이트)
const EMPTY = obj("W_Empty", {});

// ── 놀이동산 방(park) ──
const XZ = obj("W_Xz", { x: num, z: num });
const HEADBAND = obj("W_Headband", { headband_id: str });
const CHAT = obj("W_Chat", { text: str });

const PARK_WIRE: WireRoomSpec = {
    c2s: {
        [CLIENT_MESSAGE.ROOM_INFO]: EMPTY,
        [CLIENT_MESSAGE.TIME_SYNC]: EMPTY,
        [CLIENT_MESSAGE.MOVE]: obj("W_Move", { x: num, z: num, rot_y: num, anim: str }),
        [CLIENT_MESSAGE.MOVE_PATH]: obj("W_MovePath", { path: arr(num), speed: num }),
        [CLIENT_MESSAGE.RIDE_BOARD]: obj("W_RideBoard", { ride_id: str }),
        [CLIENT_MESSAGE.RIDE_LEAVE]: EMPTY,
        [CLIENT_MESSAGE.NPC_TALK]: obj("W_NpcTalk", { npc_id: str, choice_id: str }),
        [CLIENT_MESSAGE.CRAZY_BUMP_INPUT]: obj("W_CrazyBumpInput", { throttle: num, steer: num }),
        [CLIENT_MESSAGE.COTTON_CANDY_TAKE]: EMPTY,
        [CLIENT_MESSAGE.CHURROS_TAKE]: EMPTY,
        [CLIENT_MESSAGE.HEADBAND_SELECT]: HEADBAND,
        [CLIENT_MESSAGE.CHAT]: CHAT,
    },
    s2c: {
        [SERVER_MESSAGE.MOVE_CORRECTION]: XZ,
        [SERVER_MESSAGE.CRAZY_BUMP_HIT]: obj("W_CrazyBumpHit", { car_a: num, car_b: num, strength: num, x: num, z: num }),
        [SERVER_MESSAGE.CHAT_SAY]: obj("W_ChatSay", { session_id: str, text: str }),
    },
    res: {
        [CLIENT_MESSAGE.ROOM_INFO]: obj("W_RoomInfo", { room_no: num, player_count: num, max_players: num }),
        [CLIENT_MESSAGE.TIME_SYNC]: obj("W_TimeSync", { room_time: num }),
        [CLIENT_MESSAGE.RIDE_BOARD]: obj("W_RideBoardResult", { ride_id: str, seat_index: num }),
        [CLIENT_MESSAGE.RIDE_LEAVE]: XZ,
        [CLIENT_MESSAGE.NPC_TALK]: obj("W_NpcTalkResult", { npc_id: str, choice_id: str, text: str }),
        [CLIENT_MESSAGE.COTTON_CANDY_TAKE]: obj("W_CottonCandyResult", { color: str, until: num }),
        [CLIENT_MESSAGE.CHURROS_TAKE]: obj("W_ChurrosResult", { until: num }),
        [CLIENT_MESSAGE.HEADBAND_SELECT]: HEADBAND,
        [CLIENT_MESSAGE.CHAT]: CHAT,
    },
};

// ── 게임장 게임방 공통 ──
// S→C 는 envelope { type, payload, ts } 전체를 보낸다 (서버 game/common/messages.ts SendMessage)
// 같은 payload 는 같은 envelope 를 씀 (Schema 클래스가 이름별로 하나만 생기게)
const envelope_cache = new Map<WireObject, WireObject>();
function envelope(payload: WireObject): WireObject {
    let result = envelope_cache.get(payload);
    if (result === undefined) {
        result = obj(`${payload.name}_Env`, { type: str, payload, ts: str });
        envelope_cache.set(payload, result);
    }
    return result;
}

const POINT = obj("W_Point", { x: num, y: num });
const ROOM_PLAYER = obj("W_RoomPlayer", { userid: str, name: str, avatar: str });
const REPLAY = obj("W_Replay", { replay: str });
const COUNT = obj("W_Count", { count: num });
const STEPPING_PLAYER = obj("W_SteppingPlayer", { userid: str, count: num, life: num, location: POINT });
const FLAG_ANSWER_QUEST = obj("W_FlagAnswerQuest", { b: opt(num), w: opt(num) });

const ARCADE_COMMON_C2S: Record<string, WireObject> = {
    ENTER_ROOM: EMPTY,
    READY: obj("W_Ready", { ready: str }),
    GAME_RESULT: REPLAY,
};

const ARCADE_COMMON_S2C: Record<string, WireObject> = {
    ENTER_ROOM: obj("W_EnterRoom", { result: str, room: str, player1: ROOM_PLAYER, player2: opt(ROOM_PLAYER) }),
    OUT_USER: obj("W_OutUser", { userid: str }),
    GAME_START: EMPTY,
    RETURN_TO_LOBBY: EMPTY,
    OPPONENT_JOINED: obj("W_OpponentJoined", { player: ROOM_PLAYER }),
    ERROR: obj("W_Error", { code: str, message: str }),
};

// 승자·패자 정보 + 무승부 표시 (게임마다 필드가 다름, 가위바위보는 무승부 판을 다시 해서 draw 가 없음)
function gameResult(name: string, player_fields: Record<string, WireField>, draw?: WireField): WireObject {
    const player = obj(`${name}_Player`, { userid: str, win_count: num, ...player_fields });
    return obj(name, draw === undefined ? { winner: player, loser: player } : { winner: player, loser: player, draw });
}

// 게임별 전용 메시지 (공통 메시지와 type 이 같으면 이쪽이 우선)
const ARCADE_GAME_WIRE: Record<GameId, { c2s: Record<string, WireObject>; s2c: Record<string, WireObject> }> = {
    [GAME_ID.RPS]: {
        c2s: { SELECT_GAME: obj("W_RpsSelect", { select: str }) },
        s2c: {
            ONE_START: COUNT,
            ONE_REMAIN_TIME: COUNT,
            ONE_RESULT: obj("W_RpsOneResult", { player1: str, player2: str, win: opt(str) }),
            GAME_RESULT: gameResult("W_RpsGameResult", {}),
        },
    },
    [GAME_ID.OTHELLO]: {
        c2s: {
            DOLL_SELECT: obj("W_OthelloDollSelect", { color: num }),
            SELECT_GAME: obj("W_OthelloSelect", { select: POINT }),
        },
        s2c: {
            DOLL_SELECT: obj("W_OthelloDollResult", { select: map(str) }),
            DOLL_SELECT_REMAIN_TIME: COUNT,
            TURN_START: obj("W_OthelloTurnStart", { turn: str, can: arr(POINT) }),
            TURN_REMAIN_TIME: COUNT,
            SELECT_GAME: obj("W_OthelloSelectResult", {
                select: obj("W_OthelloPut", { userid: str, x: num, y: num }),
                change: arr(POINT),
            }),
            GAME_RESULT: gameResult("W_OthelloGameResult", {}, opt(str)),
            GAME_STATUS: obj("W_OthelloStatus", {
                select: map(str),
                status0: arr(POINT),
                status1: arr(POINT),
                turn: opt(str),
                can: opt(arr(POINT)),
            }),
        },
    },
    [GAME_ID.STEPPING]: {
        c2s: { MOVE_INFO: obj("W_SteppingMove", { count: num, location: POINT, save: str }) },
        s2c: {
            MAP_SELECT: obj("W_SteppingMap", { map: num }),
            GAME_REMAIN_TIME: COUNT,
            MOVE_INFO: obj("W_SteppingMoveResult", { userid: str, count: num, location: POINT, save: str, life: num }),
            GAME_STATUS: obj("W_SteppingStatus", {
                map: num,
                count: opt(num),
                player1: STEPPING_PLAYER,
                player2: STEPPING_PLAYER,
            }),
            GAME_RESULT: gameResult("W_SteppingGameResult", { score: num, life: num }, opt(str)),
        },
    },
    [GAME_ID.AIRHOCKEY]: {
        c2s: { LEVER_MOVE: obj("W_LeverMove", { loc: POINT }) },
        s2c: {
            SERVE_SELECT: obj("W_ServeSelect", { userid: str }),
            ONE_START: obj("W_AirhockeyOneStart", { serve: str }),
            PUCK_MOVE: obj("W_PuckMove", { loc: POINT, vel: POINT }),
            LEVER_MOVE: obj("W_LeverMoveResult", { user: str, loc: POINT }),
            ONE_RESULT: obj("W_AirhockeyOneResult", { win: str, win_count: num }),
            GAME_RESULT: gameResult("W_AirhockeyGameResult", { score: num }, str),
            GAME_STATUS: obj("W_AirhockeyStatus", {
                puck: obj("W_Puck", { loc: POINT, vel: POINT }),
                LEVER0: POINT,
                LEVER1: POINT,
                win_count0: num,
                win_count1: num,
                server: str,
            }),
        },
    },
    [GAME_ID.FLAG]: {
        // 안 누른 깃발은 생략(null) — 서버 flagRules.ReadAnswer 가 없음·null 을 같게 처리
        c2s: { QUEST_SHOW: obj("W_FlagAnswer", { quest: FLAG_ANSWER_QUEST }) },
        s2c: {
            ONE_START: obj("W_FlagOneStart", { no: num, total: num }),
            QUEST_SHOW: obj("W_FlagQuest", {
                quest: obj("W_FlagQuestMove", { b: num, w: num }),
                say: obj("W_FlagSay", { b: str, w: str }),
                time: num,
            }),
            ONE_RESULT: obj("W_FlagOneResult", {
                quest: str,
                score: num,
                answer: FLAG_ANSWER_QUEST,
            }),
            GAME_RESULT: obj("W_FlagGameResult", { score: num, correct_count: num }),
        },
    },
};

// 방 이름(Colyseus room name) → 메시지 정의
export const WIRE_ROOMS: Record<string, WireRoomSpec> = { [ROOM_NAME]: PARK_WIRE };
for (const game of GAME_LIST) {
    const game_wire = ARCADE_GAME_WIRE[game.id];
    const s2c: Record<string, WireObject> = {};
    for (const [type, payload] of Object.entries({ ...ARCADE_COMMON_S2C, ...game_wire.s2c })) {
        s2c[type] = envelope(payload);
    }
    WIRE_ROOMS[game.room_name] = { c2s: { ...ARCADE_COMMON_C2S, ...game_wire.c2s }, s2c, res: {} };
}
