// 통신 메시지 Schema 직렬화 — 메시지 모양(WireSpec)을 Colyseus Schema 클래스로 만들어 바이너리로 인코딩·디코딩
// shared 는 패키지를 직접 불러올 수 없어(node_modules 없음) 서버·클라이언트가 각자의 @colyseus/schema 를 넘겨 codec 을 만든다
// 메시지 정의는 wireSpecs.ts — 양쪽이 같은 정의를 쓰므로 필드 순서(Schema 필드 번호)가 항상 일치한다

// 필드 종류: 기본형 / 객체 / 배열 / 맵(키 문자열) / 생략 가능
export type WirePrimitive = "string" | "number" | "boolean";
export interface WireObject {
    kind: "object";
    // Schema 클래스 이름 (전체에서 겹치지 않게)
    name: string;
    fields: Record<string, WireField>;
}
export interface WireArray {
    kind: "array";
    item: WirePrimitive | WireObject;
}
export interface WireMap {
    kind: "map";
    item: WirePrimitive | WireObject;
}
// 값이 없으면(undefined·null) 보내지 않고, 받는 쪽에서도 필드가 없음 (Schema .optional())
export interface WireOptional {
    kind: "optional";
    field: WirePrimitive | WireObject | WireArray | WireMap;
}
export type WireField = WirePrimitive | WireObject | WireArray | WireMap | WireOptional;

// 정의 작성용 도우미
export const wire = {
    str: "string" as const,
    num: "number" as const,
    bool: "boolean" as const,
    obj(name: string, fields: Record<string, WireField>): WireObject {
        return { kind: "object", name, fields };
    },
    arr(item: WirePrimitive | WireObject): WireArray {
        return { kind: "array", item };
    },
    map(item: WirePrimitive | WireObject): WireMap {
        return { kind: "map", item };
    },
    opt(field: WireOptional["field"]): WireOptional {
        return { kind: "optional", field };
    },
};

// 방 하나의 메시지 정의 — type 별 payload 모양
export interface WireRoomSpec {
    // 클라이언트 → 서버 (send·request 의 payload)
    c2s: Record<string, WireObject>;
    // 서버 → 클라이언트 (send·broadcast)
    s2c: Record<string, WireObject>;
    // 요청(room.request)의 응답 — 여기 있는 type 은 요청/응답 방식, 없으면 보내기만 하는 방식
    res: Record<string, WireObject>;
}

// 서버·클라이언트가 넘겨주는 @colyseus/schema 모듈 (쓰는 부분만)
/* eslint-disable @typescript-eslint/no-explicit-any */
export interface SchemaLib {
    schema: (fields: any, name?: string) => any;
    t: any;
    Encoder: new (state: any) => { encodeAll: () => Uint8Array };
    Decoder: new (state: any) => { decode: (bytes: Uint8Array) => unknown };
    ArraySchema: new (...items: any[]) => any;
    MapSchema: new () => { set: (key: string, value: unknown) => unknown };
}

export interface WireCodec {
    encode(spec: WireObject, plain: unknown): Uint8Array;
    decode(spec: WireObject, bytes: Uint8Array): unknown;
}

export function createWireCodec(lib: SchemaLib): WireCodec {
    const class_cache = new Map<WireObject, any>();

    function itemType(item: WirePrimitive | WireObject): unknown {
        if (item === "number") {
            return "float64";
        }
        return typeof item === "string" ? item : classOf(item);
    }

    function fieldBuilder(field: WireField): any {
        if (field === "number") {
            // t.number() 는 소수를 float32 로 줄여 보내므로(0.1 → 0.10000000149…) 기존 msgpack 과 같은 float64 로 보냄
            return lib.t.float64();
        }
        if (typeof field === "string") {
            return lib.t[field]();
        }
        switch (field.kind) {
            case "object":
                return lib.t.ref(classOf(field));
            case "array":
                return lib.t.array(itemType(field.item));
            case "map":
                return lib.t.map(itemType(field.item));
            case "optional":
                return fieldBuilder(field.field).optional();
        }
    }

    function classOf(spec: WireObject): any {
        let cls = class_cache.get(spec);
        if (cls === undefined) {
            const fields: Record<string, unknown> = {};
            for (const [key, field] of Object.entries(spec.fields)) {
                fields[key] = fieldBuilder(field);
            }
            cls = lib.schema(fields, spec.name);
            class_cache.set(spec, cls);
        }
        return cls;
    }

    // 일반 객체 → Schema 인스턴스 (정의에 없는 필드는 버리고, 기본형은 타입이 맞을 때만 넣음)
    function toValue(field: WireField, value: unknown): unknown {
        if (value === undefined || value === null) {
            return undefined;
        }
        if (typeof field === "string") {
            return typeof value === field ? value : undefined;
        }
        switch (field.kind) {
            case "object":
                return toInstance(field, value);
            case "array": {
                if (!Array.isArray(value)) {
                    return undefined;
                }
                const items = value.map((item) => toValue(field.item, item)).filter((item) => item !== undefined);
                return new lib.ArraySchema(...items);
            }
            case "map": {
                if (typeof value !== "object") {
                    return undefined;
                }
                const map = new lib.MapSchema();
                for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
                    const converted = toValue(field.item, item);
                    if (converted !== undefined) {
                        map.set(key, converted);
                    }
                }
                return map;
            }
            case "optional":
                return toValue(field.field, value);
        }
    }

    function toInstance(spec: WireObject, plain: unknown): any {
        const instance = new (classOf(spec))();
        if (typeof plain !== "object" || plain === null) {
            return instance;
        }
        const source = plain as Record<string, unknown>;
        for (const [key, field] of Object.entries(spec.fields)) {
            const value = toValue(field, source[key]);
            if (value !== undefined) {
                instance[key] = value;
            }
        }
        return instance;
    }

    return {
        encode(spec, plain) {
            // encodeAll 은 인코더 내부 버퍼를 가리키므로 복사해서 돌려줌
            return new lib.Encoder(toInstance(spec, plain)).encodeAll().slice();
        },
        decode(spec, bytes) {
            const instance = new (classOf(spec))();
            new lib.Decoder(instance).decode(bytes);
            return instance.toJSON();
        },
    };
}
/* eslint-enable @typescript-eslint/no-explicit-any */
