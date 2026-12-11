// 서버 쪽 Schema 직렬화 송수신 — 메시지 정의는 shared/wireSpecs.ts
//  · 보내기만 하는 메시지: ROOM_DATA_BYTES (Schema 바이트 그대로) — onMessageBytes / sendBytes / broadcastBytes
//  · 요청/응답(room.request): 요청·응답 본문 모두 Schema 바이트 (Colyseus 요청 프레임이 바이트를 bin 으로 감쌈)
//    실패는 지금처럼 ServerError(4200, ERROR_CODE) — 오류 응답은 Colyseus 가 만드는 프레임이라 그대로 둔다
import * as schema_lib from "@colyseus/schema";
import { ServerError, type Client, type Room } from "@colyseus/core";
import { ERROR_CODE, WIRE_ROOMS, createWireCodec, type WireObject, type WireRoomSpec } from "@shared";

const REQUEST_REJECT_CODE = 4200;

const codec = createWireCodec(schema_lib);

type Direction = keyof WireRoomSpec;

function specOf(room: Room, direction: Direction, type: string): WireObject {
    const spec = WIRE_ROOMS[room.roomName]?.[direction][type];
    if (spec === undefined) {
        // 정의 누락은 개발 중에 바로 드러나도록 예외
        throw new Error(`[wire] ${room.roomName} ${direction} "${type}" 메시지 정의가 없음 (shared/wireSpecs.ts)`);
    }
    return spec;
}

function decodePayload(spec: WireObject, message: unknown): unknown {
    if (message === undefined) {
        return codec.decode(spec, new Uint8Array(0));
    }
    if (!(message instanceof Uint8Array)) {
        throw new Error("Schema 바이트가 아닌 메시지");
    }
    return codec.decode(spec, message);
}

// 메시지 받기 — 정의의 res 에 있으면 요청/응답(반환값이 응답), 없으면 보내기만 하는 메시지
export function onWireMessage(room: Room, type: string, handler: (client: Client, payload: unknown) => unknown): void {
    const payload_spec = specOf(room, "c2s", type);
    const response_spec = WIRE_ROOMS[room.roomName]?.res[type];
    if (response_spec === undefined) {
        room.onMessageBytes(type, (client: Client, bytes: Uint8Array) => {
            let payload: unknown;
            try {
                payload = decodePayload(payload_spec, bytes);
            } catch (error) {
                console.warn(`[wire] ${room.roomName} "${type}" 디코딩 실패 sessionId=${client.sessionId}`, error);
                return;
            }
            handler(client, payload);
        });
        return;
    }
    room.onMessage(type, (client: Client, message: unknown) => {
        let payload: unknown;
        try {
            payload = decodePayload(payload_spec, message);
        } catch {
            throw new ServerError(REQUEST_REJECT_CODE, ERROR_CODE.INVALID_PAYLOAD);
        }
        const result = handler(client, payload);
        if (result instanceof Promise) {
            return result.then((value) => codec.encode(response_spec, value));
        }
        return codec.encode(response_spec, result);
    });
}

function encodeOrLog(room: Room, type: string, payload: unknown): Uint8Array | null {
    try {
        return codec.encode(specOf(room, "s2c", type), payload);
    } catch (error) {
        // 게임 진행 중 예외로 방이 멈추지 않게 — 로그만 남기고 이 메시지는 버림
        console.error(`[wire] ${room.roomName} "${type}" 인코딩 실패`, error);
        return null;
    }
}

export function sendWire(room: Room, client: Client, type: string, payload: unknown): void {
    const bytes = encodeOrLog(room, type, payload);
    if (bytes !== null) {
        client.sendBytes(type, bytes);
    }
}

export function broadcastWire(room: Room, type: string, payload: unknown, options?: { except?: Client | Client[] }): void {
    const bytes = encodeOrLog(room, type, payload);
    if (bytes !== null) {
        room.broadcastBytes(type, bytes, options ?? {});
    }
}
