// 서버 접속 — park 방·게임방 입장, 메시지 Schema 직렬화, 오류 메시지 변환
import { Client, MatchMakeError, type Room } from "@colyseus/sdk";
import * as schema_lib from "@colyseus/schema";
import { CLIENT_MESSAGE, ERROR_CODE, ROOM_NAME, WIRE_ROOMS, createWireCodec, type RoomInfo, type WireObject } from "@shared";
import { SERVER_URL } from "../config";

const colyseus_client = new Client(SERVER_URL);

// 서버 ERROR_CODE → 사용자 안내 문구
const JOIN_ERROR_TEXT: Record<string, string> = {
    [ERROR_CODE.INVALID_NAME]: "사용할 수 없는 별명이에요. 다른 별명을 입력해 주세요.",
    [ERROR_CODE.DUPLICATE_NAME]: "이미 놀이동산에 같은 별명의 오리가 있어요. 다른 별명을 입력해 주세요.",
    [ERROR_CODE.ROOM_FULL]: "놀이동산이 가득 찼어요. 잠시 후 다시 시도해 주세요.",
};

const CONNECT_FAIL_TEXT = "서버에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.";

export interface JoinResult {
    room: Room;
    // 방 정보 조회에 실패하면 null (입장 자체는 성공한 상태)
    room_info: RoomInfo | null;
}

// 초당 여러 번 오가는 메시지 — 기본은 콘솔에서 제외, window.__net_log_all = true 면 함께 출력
const NOISY_TYPES = new Set<string>([CLIENT_MESSAGE.MOVE, CLIENT_MESSAGE.CRAZY_BUMP_INPUT]);

function isNetLogged(type: unknown): boolean {
    const log_all = (window as unknown as { __net_log_all?: boolean }).__net_log_all === true;
    return log_all || !NOISY_TYPES.has(String(type));
}

const wire_codec = createWireCodec(schema_lib);

// 방의 송수신을 Schema 직렬화로 바꿈 (메시지 정의 shared/wireSpecs.ts, 서버 쪽은 server/src/net/wire.ts)
//  · send → sendBytes(Schema 바이트), request → 요청·응답 본문 모두 Schema 바이트, 서버 메시지 → 받자마자 디코딩
//  · 게임 코드는 지금처럼 일반 객체로 send·request·onMessage 를 씀
// net_log: 개발 서버에서 송수신 내용(디코딩한 값과 바이트 수)을 콘솔에 출력 — 게임장 게임방은 자체 로그가 있어 park 방만
function attachWire(room: Room, room_name: string, net_log: boolean): void {
    const spec = WIRE_ROOMS[room_name];
    if (spec === undefined) {
        throw new Error(`[wire] ${room_name} 메시지 정의가 없음 (shared/wireSpecs.ts)`);
    }
    const log = net_log && import.meta.env.DEV;
    const tag = `[net:${room_name}]`;
    const raw = room as unknown as {
        request: (type: unknown, payload?: unknown, ...rest: unknown[]) => Promise<unknown>;
        dispatchMessage: (type: unknown, message: unknown) => void;
    };
    const original_request = raw.request.bind(room);
    const original_dispatch = raw.dispatchMessage.bind(room);

    function payloadSpec(type: unknown): WireObject {
        const payload_spec = spec.c2s[String(type)];
        if (payload_spec === undefined) {
            throw new Error(`[wire] ${room_name} c2s "${String(type)}" 메시지 정의가 없음 (shared/wireSpecs.ts)`);
        }
        return payload_spec;
    }

    (room as unknown as { send: (type: unknown, payload?: unknown) => void }).send = (type, payload) => {
        const bytes = wire_codec.encode(payloadSpec(type), payload);
        if (log && isNetLogged(type)) {
            console.log(`${tag} C→S send`, type, payload, `(${bytes.byteLength} bytes)`);
        }
        room.sendBytes(String(type), bytes);
    };
    raw.request = (type, payload, ...rest) => {
        const bytes = wire_codec.encode(payloadSpec(type), payload);
        const response_spec = spec.res[String(type)];
        if (log) {
            console.log(`${tag} C→S request`, type, payload, `(${bytes.byteLength} bytes)`);
        }
        return original_request(type, bytes, ...rest).then((result) => {
            const decoded = response_spec !== undefined && result instanceof Uint8Array ? wire_codec.decode(response_spec, result) : result;
            if (log) {
                console.log(`${tag} S→C response`, type, decoded, result instanceof Uint8Array ? `(${result.byteLength} bytes)` : "");
            }
            return decoded;
        }, (error: unknown) => {
            if (log) {
                console.warn(`${tag} S→C response 실패`, type, error);
            }
            throw error;
        });
    };
    raw.dispatchMessage = (type, message) => {
        const message_spec = spec.s2c[String(type)];
        let decoded = message;
        if (message_spec !== undefined && message instanceof Uint8Array) {
            try {
                decoded = wire_codec.decode(message_spec, message);
            } catch (error) {
                console.warn(`${tag} "${String(type)}" 디코딩 실패`, error);
                return;
            }
        }
        if (log && isNetLogged(type)) {
            console.log(`${tag} S→C message`, type, decoded, message instanceof Uint8Array ? `(${message.byteLength} bytes)` : "");
        }
        original_dispatch(type, decoded);
    };
}

interface StateChange {
    ref: unknown;
    op: number;
    field?: string;
    dynamicIndex?: number | string;
    value: unknown;
}

type StateDecoder = { triggerChanges?: (changes: StateChange[]) => void };

// 개발 서버에서만 서버가 보낸 상태 패치 중 players 맵 변경을 받은 그대로 콘솔에 출력 (나·타인 모두, 20Hz)
// 패치 하나 = 한 줄 { session_id: { 바뀐 필드: 받은 값 } } — 반올림·가공 없음, 새로 들어온 플레이어는 전체 필드, 나간 플레이어는 null
// 디코더의 triggerChanges(패치를 풀 때 바뀐 항목 목록)를 감싸서 읽음 — 게임 코드의 Callbacks 도 같은 자리를 쓰므로 덮어쓰지 않고 함께 호출
// window.__net_log_move = false 면 출력 안 함
function attachPlayersPatchLog(room: Room): void {
    if (!import.meta.env.DEV) {
        return;
    }
    const decoder = (room as unknown as { serializer?: { decoder?: StateDecoder } }).serializer?.decoder;
    if (decoder === undefined) {
        return;
    }
    let inner = decoder.triggerChanges;
    const logChanges = (changes: StateChange[]): void => {
        if ((window as unknown as { __net_log_move?: boolean }).__net_log_move === false) {
            return;
        }
        const players = (room.state as { players?: Map<string, unknown> } | undefined)?.players;
        if (players === undefined) {
            return;
        }
        // Player 객체 → 맵의 키(session_id)
        const key_of = new Map<unknown, string>();
        // 클릭 이동 경로 배열 → session_id (배열 안쪽이 바뀐 패치는 path 전체를 찍음)
        const path_of = new Map<unknown, string>();
        players.forEach((player, session_id) => {
            key_of.set(player, session_id);
            path_of.set((player as { path?: unknown }).path, session_id);
        });
        const received: Record<string, Record<string, unknown> | null> = {};
        for (const change of changes) {
            if (change.ref === players && change.dynamicIndex !== undefined) {
                // 맵 항목 추가(전체 필드) / 삭제(null)
                const value = change.value as { toJSON?: () => Record<string, unknown> } | undefined;
                received[String(change.dynamicIndex)] = value?.toJSON?.() ?? null;
                continue;
            }
            const path_owner = path_of.get(change.ref);
            if (path_owner !== undefined) {
                const entry = (received[path_owner] ??= {});
                if (entry !== null) {
                    entry.path = (change.ref as { toJSON(): unknown }).toJSON();
                }
                continue;
            }
            const session_id = key_of.get(change.ref);
            if (session_id === undefined || change.field === undefined) {
                continue;
            }
            const entry = (received[session_id] ??= {});
            if (entry !== null) {
                entry[change.field] = change.value;
            }
        }
        if (Object.keys(received).length > 0) {
            console.log("players", JSON.stringify(received));
        }
    };
    Object.defineProperty(decoder, "triggerChanges", {
        configurable: true,
        get: () => (changes: StateChange[]) => {
            logChanges(changes);
            inner?.(changes);
        },
        set: (callback: StateDecoder["triggerChanges"]) => {
            inner = callback;
        },
    });
}

// 정원이 찬 방은 건너뛰고 빈자리가 있는 방에 입장, 모두 차 있으면 서버가 새 방을 생성
export async function joinPark(name: string): Promise<JoinResult> {
    const room = await colyseus_client.joinOrCreate(ROOM_NAME, { name });
    // 통신 로그는 끄고(true 면 송수신 전체 출력) players 맵 패치만 받은 그대로 출력
    attachWire(room, ROOM_NAME, false);
    attachPlayersPatchLog(room);
    let room_info: RoomInfo | null = null;
    try {
        room_info = await room.request<undefined, RoomInfo>(CLIENT_MESSAGE.ROOM_INFO);
    } catch (error) {
        console.warn("[connection] 방 정보 조회 실패", error);
    }
    return { room, room_info };
}

export function toJoinErrorText(error: unknown): string {
    if (error instanceof MatchMakeError) {
        return JOIN_ERROR_TEXT[error.message] ?? CONNECT_FAIL_TEXT;
    }
    return CONNECT_FAIL_TEXT;
}

// 게임장 게임방 입장 — 빈자리가 있는 방(상대를 기다리는 방)에 들어가고, 없으면 서버가 새 방을 만듦
// avatar: 놀이동산 캐릭터 look_key ("별명|#rrggbb") — 상대 화면에도 같은 캐릭터로 보임
export async function joinGameRoom(room_name: string, name: string, avatar: string): Promise<Room> {
    const room = await colyseus_client.joinOrCreate(room_name, { name, avatar });
    attachWire(room, room_name, false);
    return room;
}
