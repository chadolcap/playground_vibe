// 놀이동산 월드 방
// 입장(별명 검증·중복 거부·방 번호·색 배정), 이동 검증, 탑승·하차, NPC 대화, 간식(솜사탕·츄러스) 받기, 머리띠 고르기, 채팅, 퇴장·재접속 유예
import { Room, ServerError, type Client } from "@colyseus/core";
import {
    CRAZY_BUMP,
    CHAT_RULE,
    CLIENT_MESSAGE,
    GAME_LIST,
    CHURROS_COLOR,
    CHURROS_SECONDS,
    CHURROS_CART,
    COTTON_CANDY_CART,
    COTTON_CANDY_COLORS,
    COTTON_CANDY_SECONDS,
    SNACK_KIND,
    ERROR_CODE,
    HEADBAND_NONE,
    NPC_ID_PREFIX,
    RIDE_ID,
    PLAYER_ANIM,
    RIDES,
    RIDE_LIST,
    ROOM_MAX_CLIENTS,
    SEAT_KIND,
    SERVER_MESSAGE,
    SPAWN_POINT,
    SPAWN_RADIUS,
    checkNickname,
    getRideGate,
    isHeadbandId,
    isNearCart,
    isNearShop,
    isNearRide,
    isNpcChoiceId,
    getNpcSeats,
    isRideId,
    nicknameKey,
    normalizeChat,
    type CrazyBumpInputPayload,
    type ChatResult,
    type ChatSay,
    type ChurrosResult,
    type CottonCandyResult,
    type SnackCart,
    type HeadbandSelectResult,
    type ErrorCode,
    type MoveCorrection,
    type NpcTalkResult,
    type RideBoardResult,
    type RideId,
    type RideLeaveResult,
    type RoomInfo,
    type TimeSyncResult,
} from "@shared";
import { getNpcReply } from "../data/npcDialogs";
import { hueToHex, pickHue } from "../logic/colors";
import { Npc, ParkState, Player, Ride, Seat } from "../schema/ParkState";
import { CrazyBumpArena } from "./crazyBumpArena";
import { PlayerMovement } from "./playerMovement";
import { InterestManager } from "./interest";
import * as gamePresence from "../game/common/gamePresence";
import { broadcastWire, onWireMessage, sendWire } from "../net/wire";

// 입장 거부·요청 실패 시 오류 번호 (메시지에는 ERROR_CODE 문자열을 담음)
const JOIN_REJECT_CODE = 4100;
const REQUEST_REJECT_CODE = 4200;

// 상태 동기화 주기 50ms = 20Hz
const PATCH_INTERVAL_MS = 50;

// 클라이언트당 초당 최대 메시지 수 (이동 15Hz + 요청 여유분, 초과 시 연결 끊김)
const MAX_MESSAGES_PER_SECOND = 40;

// 연결이 끊긴 플레이어를 남겨 두고 재접속을 기다리는 시간(초)
const RECONNECT_SECONDS = 20;

// 하차 시 게이트 주변으로 흩어지는 반경 (여러 명이 한 점에 겹치지 않게)
const EXIT_SCATTER_RADIUS = 2;

// NPC 오리 몸통 색 (플레이어 색과 구분되도록 클래식한 오리색 위주)
const NPC_COLORS = ["#ffd84d", "#ffe680", "#f5c242", "#fff1a8", "#ffcf5c"];

// 사용 중인 방 번호 (이 서버 프로세스 기준)
const used_room_nos = new Set<number>();

// 비어 있는 가장 작은 번호를 배정 → 사라진 방 번호는 다음 새 방이 재사용
function acquireRoomNo(): number {
    let room_no = 1;
    while (used_room_nos.has(room_no)) {
        room_no += 1;
    }
    used_room_nos.add(room_no);
    return room_no;
}

function releaseRoomNo(room_no: number): void {
    used_room_nos.delete(room_no);
}

function rejectJoin(code: ErrorCode): never {
    throw new ServerError(JOIN_REJECT_CODE, code);
}

// 요청(room.request) 실패 — 클라이언트의 request 프로미스가 이 코드로 reject 됨
function rejectRequest(code: ErrorCode): never {
    throw new ServerError(REQUEST_REJECT_CODE, code);
}

// 중심점 주변 반경 안의 무작위 좌표
function scatterAround(center: { x: number; z: number }, radius: number): { x: number; z: number } {
    const angle = Math.random() * Math.PI * 2;
    const distance = Math.sqrt(Math.random()) * radius;
    return { x: center.x + Math.cos(angle) * distance, z: center.z + Math.sin(angle) * distance };
}

export interface ParkJoinOptions {
    name?: unknown;
}

export class ParkRoom extends Room<{ state: ParkState }> {
    maxClients = ROOM_MAX_CLIENTS;
    patchRate = PATCH_INTERVAL_MS;
    maxMessagesPerSecond = MAX_MESSAGES_PER_SECOND;
    state = new ParkState();

    private room_no = 0;
    // 방 생성 시각 (ms) — 방 시각(room_time) = 지금 - 생성 시각, 놀이기구 움직임의 공통 기준
    private created_at = 0;
    // session_id → 별명 중복 비교 키
    private name_keys = new Map<string, string>();
    // session_id → 배정한 hue (색 중복 방지)
    private player_hues = new Map<string, number>();
    // session_id → 마지막으로 인정한 이동 (속도 검증 기준) — 위치 전송·클릭 이동 경로 검사 (playerMovement.ts)
    private movement = new PlayerMovement(() => this.clock.currentTime, () => this.roomTime());
    // 관심 영역 — 가까운 플레이어·CRAZY BUMP 만 정확한 위치를 매 패치로 (interest.ts)
    private interest = new InterestManager({
        players: this.state.players,
        cars: this.state.crazy_bump_cars,
        positionOf: (player) => this.movement.positionOf(player),
    });
    // session_id → 마지막으로 채팅한 시각 (ms, 도배 방지)
    private last_chat_at = new Map<string, number>();
    // CRAZY BUMP 경기장 (서버 물리)
    private crazy_bump_arena: CrazyBumpArena | null = null;
    // 게임장 인원 구독 해제
    private stop_game_counts: (() => void) | null = null;

    onCreate(): void {
        this.room_no = acquireRoomNo();
        this.created_at = Date.now();
        // 매치메이킹 목록(getAvailableRooms 등)에서도 방 번호를 볼 수 있도록 기록
        void this.setMetadata({ room_no: this.room_no });
        this.setupRides();

        // CRAZY BUMP: 초당 30회 물리 계산, 세게 부딪히면 방 전체에 알림 (충돌 연출용)
        this.crazy_bump_arena = new CrazyBumpArena(
            this.state.crazy_bump_cars,
            RIDES.crazy_bump.seat_count,
            (hit) => broadcastWire(this, SERVER_MESSAGE.CRAZY_BUMP_HIT, hit),
        );
        this.setSimulationInterval((delta_ms) => {
            const seats = this.state.rides.get(RIDE_ID.CRAZY_BUMP)?.seats;
            if (seats !== undefined) {
                this.crazy_bump_arena?.step(delta_ms / 1000, [...seats], this.clock.currentTime / 1000);
            }
        }, 1000 / CRAZY_BUMP.SIMULATION_RATE);
        this.interest.start(this.clock);
        onWireMessage(this, CLIENT_MESSAGE.CRAZY_BUMP_INPUT, (client, payload: unknown) => this.handleCrazyBumpInput(client, payload));

        onWireMessage(this, CLIENT_MESSAGE.ROOM_INFO, (): RoomInfo => ({
            room_no: this.room_no,
            player_count: this.clients.length,
            max_players: this.maxClients,
        }));
        onWireMessage(this, CLIENT_MESSAGE.TIME_SYNC, (): TimeSyncResult => ({ room_time: this.roomTime() }));
        onWireMessage(this, CLIENT_MESSAGE.MOVE, (client, payload: unknown) => this.handleMove(client, payload));
        onWireMessage(this, CLIENT_MESSAGE.MOVE_PATH, (client, payload: unknown) => this.handleMove(client, payload, true));
        onWireMessage(this, CLIENT_MESSAGE.RIDE_BOARD, (client, payload: unknown) => this.handleRideBoard(client, payload));
        onWireMessage(this, CLIENT_MESSAGE.RIDE_LEAVE, (client) => this.handleRideLeave(client));
        onWireMessage(this, CLIENT_MESSAGE.NPC_TALK, (client, payload: unknown) => this.handleNpcTalk(client, payload));
        onWireMessage(this, CLIENT_MESSAGE.COTTON_CANDY_TAKE, (client) => this.handleCottonCandyTake(client));
        onWireMessage(this, CLIENT_MESSAGE.CHURROS_TAKE, (client) => this.handleChurrosTake(client));
        onWireMessage(this, CLIENT_MESSAGE.HEADBAND_SELECT, (client, payload: unknown) => this.handleHeadbandSelect(client, payload));
        onWireMessage(this, CLIENT_MESSAGE.CHAT, (client, payload: unknown) => this.handleChat(client, payload));

        // 게임장 게임별 인원 — 게임방 입장·퇴장 때마다 상태에 반영 (게임기 이름표)
        this.applyGameCounts(gamePresence.GetGameCounts());
        this.stop_game_counts = gamePresence.Subscribe((counts) => this.applyGameCounts(counts));

        console.log(`[ParkRoom] ${this.room_no}번 방 생성 (${this.roomId})`);
    }

    // 입장 전 검증 — 여기서 던진 오류는 클라이언트의 joinOrCreate 실패로 전달됨
    onAuth(_client: Client, options: ParkJoinOptions): { name: string } {
        const result = checkNickname(options?.name);
        if (!result.ok) {
            rejectJoin(result.code);
        }
        if (this.isNameTaken(result.name)) {
            rejectJoin(ERROR_CODE.DUPLICATE_NAME);
        }
        return { name: result.name };
    }

    onJoin(client: Client): void {
        const name: string = client.auth.name;
        // onAuth 와 onJoin 사이에 같은 별명이 먼저 입장했을 수 있으므로 다시 확인
        if (this.isNameTaken(name)) {
            rejectJoin(ERROR_CODE.DUPLICATE_NAME);
        }
        this.name_keys.set(client.sessionId, nicknameKey(name));

        const hue = pickHue([...this.player_hues.values()]);
        this.player_hues.set(client.sessionId, hue);

        const spawn = scatterAround(SPAWN_POINT, SPAWN_RADIUS);
        const player = new Player({
            session_id: client.sessionId,
            name,
            color: hueToHex(hue),
            x: spawn.x,
            y: 0,
            z: spawn.z,
            // 입구에서 공원 안쪽(-z 방향)을 바라봄
            rot_y: Math.PI,
        });
        this.state.players.set(client.sessionId, player);
        this.interest.join(client, player);
        this.movement.reset(client.sessionId, spawn.x, spawn.z);
        console.log(`[ParkRoom] ${this.room_no}번 방 입장 "${name}" (${this.clients.length}/${this.maxClients})`);
    }

    // 의도치 않은 연결 끊김 — 플레이어·좌석을 유지한 채 재접속을 기다림
    async onDrop(client: Client): Promise<void> {
        const player = this.state.players.get(client.sessionId);
        if (player !== undefined) {
            player.connected = false;
        }
        await this.allowReconnection(client, RECONNECT_SECONDS);
    }

    onReconnect(client: Client): void {
        const player = this.state.players.get(client.sessionId);
        if (player !== undefined) {
            player.connected = true;
            this.movement.reset(client.sessionId, player.x, player.z);
            this.interest.join(client, player);
        }
        console.log(`[ParkRoom] ${this.room_no}번 방 재접속 ${client.sessionId}`);
    }

    // 실제 퇴장 (직접 나가기 또는 재접속 유예 시간 초과)
    onLeave(client: Client): void {
        const player = this.state.players.get(client.sessionId);
        if (player !== undefined && player.ride_id !== "") {
            this.vacateSeat(player);
        }
        this.state.players.delete(client.sessionId);
        this.name_keys.delete(client.sessionId);
        this.player_hues.delete(client.sessionId);
        this.movement.remove(client.sessionId);
        this.interest.leave(client.sessionId);
        this.last_chat_at.delete(client.sessionId);
        console.log(`[ParkRoom] ${this.room_no}번 방 퇴장 ${client.sessionId}`);
    }

    onDispose(): void {
        this.stop_game_counts?.();
        releaseRoomNo(this.room_no);
        console.log(`[ParkRoom] ${this.room_no}번 방 제거`);
    }

    // 게임별 인원을 상태에 반영 (모든 게임을 0 부터 채워 클라이언트가 항상 값을 읽을 수 있게)
    private applyGameCounts(counts: ReadonlyMap<string, number>): void {
        for (const game of GAME_LIST) {
            const count = counts.get(game.id) ?? 0;
            if (this.state.game_counts.get(game.id) !== count) {
                this.state.game_counts.set(game.id, count);
            }
        }
    }

    // 기구 좌석 생성 + 일부 좌석에 NPC 배치 (npc_1, npc_2, … 방마다 1부터)
    private setupRides(): void {
        let npc_no = 0;
        for (const ride_info of RIDE_LIST) {
            const ride = new Ride({ id: ride_info.id });
            for (let index = 0; index < ride_info.seat_count; index += 1) {
                ride.seats.push(new Seat());
            }
            // NPC 를 정해진 좌석(npc_seats, 검증됨)에, 없으면 좌석 전체에 고르게 흩어 앉힘
            const npc_seats = getNpcSeats(ride_info);
            for (let order = 0; order < ride_info.npc_count; order += 1) {
                npc_no += 1;
                const seat_index = npc_seats[order];
                const npc_id = `${NPC_ID_PREFIX}${npc_no}`;
                ride.seats[seat_index].kind = SEAT_KIND.NPC;
                ride.seats[seat_index].occupant_id = npc_id;
                this.state.npcs.set(npc_id, new Npc({
                    id: npc_id,
                    ride_id: ride_info.id,
                    seat_index,
                    color: NPC_COLORS[npc_no % NPC_COLORS.length],
                }));
            }
            this.state.rides.set(ride_info.id, ride);
        }
    }

    // is_path: 클릭 이동 경로(MOVE_PATH), 아니면 위치 전송(MOVE)
    private handleMove(client: Client, payload: unknown, is_path = false): void {
        const player = this.state.players.get(client.sessionId);
        // 탑승 중에는 위치가 좌석에 고정되므로 이동 무시
        if (player === undefined || player.ride_id !== "") {
            return;
        }
        const correction = is_path ? this.movement.applyPath(player, payload) : this.movement.applyMove(player, payload);
        if (correction !== null) {
            // 서버가 인정한 마지막 위치로 되돌리도록 알림
            sendWire(this, client, SERVER_MESSAGE.MOVE_CORRECTION, correction);
        }
    }

    private handleRideBoard(client: Client, payload: unknown): RideBoardResult {
        const player = this.getPlayerOrReject(client);
        const ride_id = (payload as { ride_id?: unknown } | null)?.ride_id;
        if (!isRideId(ride_id)) {
            rejectRequest(ERROR_CODE.UNKNOWN_RIDE);
        }
        if (player.ride_id !== "") {
            rejectRequest(ERROR_CODE.ALREADY_RIDING);
        }
        if (!this.isNearRideGate(player, ride_id)) {
            rejectRequest(ERROR_CODE.RIDE_TOO_FAR);
        }
        const ride = this.state.rides.get(ride_id);
        const seat_index = ride === undefined ? -1 : ride.seats.findIndex((seat) => seat.kind === SEAT_KIND.EMPTY);
        if (ride === undefined || seat_index < 0) {
            rejectRequest(ERROR_CODE.RIDE_FULL);
        }
        this.movement.settle(player);
        ride.seats[seat_index].kind = SEAT_KIND.PLAYER;
        ride.seats[seat_index].occupant_id = client.sessionId;
        player.ride_id = ride_id;
        player.seat_index = seat_index;
        player.anim = PLAYER_ANIM.SIT;
        console.log(`[ParkRoom] ${this.room_no}번 방 탑승 "${player.name}" → ${ride_id} #${seat_index}`);
        return { ride_id, seat_index };
    }

    private handleRideLeave(client: Client): RideLeaveResult {
        const player = this.getPlayerOrReject(client);
        if (player.ride_id === "" || !isRideId(player.ride_id)) {
            rejectRequest(ERROR_CODE.NOT_RIDING);
        }
        const exit = scatterAround(getRideGate(RIDES[player.ride_id]), EXIT_SCATTER_RADIUS);
        this.vacateSeat(player);
        player.x = exit.x;
        player.z = exit.z;
        player.anim = PLAYER_ANIM.IDLE;
        this.movement.reset(client.sessionId, exit.x, exit.z);
        return { x: exit.x, z: exit.z };
    }

    private handleNpcTalk(client: Client, payload: unknown): NpcTalkResult {
        const player = this.getPlayerOrReject(client);
        const { npc_id, choice_id } = (payload ?? {}) as { npc_id?: unknown; choice_id?: unknown };
        const npc = typeof npc_id === "string" ? this.state.npcs.get(npc_id) : undefined;
        if (npc === undefined || !isRideId(npc.ride_id)) {
            rejectRequest(ERROR_CODE.UNKNOWN_NPC);
        }
        if (!isNpcChoiceId(choice_id)) {
            rejectRequest(ERROR_CODE.UNKNOWN_CHOICE);
        }
        // 같은 기구에 타고 있거나, 그 기구 근처(게이트·기구 영역)에 있어야 대화 가능
        if (player.ride_id !== npc.ride_id && !this.isNearRideGate(player, npc.ride_id)) {
            rejectRequest(ERROR_CODE.NPC_TOO_FAR);
        }
        return { npc_id: npc.id, choice_id, text: getNpcReply(npc.ride_id, choice_id) };
    }

    // 솜사탕 받기 — 걸어서 수레 창구 앞에 있고, 들고 있던 간식을 다 먹었을 때만 (탑승 중에도 계속 들고 있음)
    private handleCottonCandyTake(client: Client): CottonCandyResult {
        const color = COTTON_CANDY_COLORS[Math.floor(Math.random() * COTTON_CANDY_COLORS.length)];
        const player = this.giveSnack(client, COTTON_CANDY_CART, SNACK_KIND.COTTON_CANDY, color, COTTON_CANDY_SECONDS);
        return { color: player.snack_color, until: player.snack_until };
    }

    // 츄러스 받기 — 솜사탕과 같은 규칙 (간식은 한 번에 하나)
    private handleChurrosTake(client: Client): ChurrosResult {
        const player = this.giveSnack(client, CHURROS_CART, SNACK_KIND.CHURROS, CHURROS_COLOR, CHURROS_SECONDS);
        return { until: player.snack_until };
    }

    // 간식 주기 공통 검사: 걸어서 그 수레 창구 앞 → 들고 있던 간식을 다 먹었는지
    private giveSnack(client: Client, cart: SnackCart, kind: string, color: string, seconds: number): Player {
        const player = this.getPlayerOrReject(client);
        if (player.ride_id !== "" || !isNearCart(this.movement.positionOf(player).x, this.movement.positionOf(player).z, 0, cart)) {
            rejectRequest(ERROR_CODE.CART_TOO_FAR);
        }
        const now = this.roomTime();
        if (player.snack_until > now) {
            rejectRequest(ERROR_CODE.ALREADY_HAS_SNACK);
        }
        player.snack_kind = kind;
        player.snack_color = color;
        player.snack_until = now + seconds * 1000;
        return player;
    }

    // 머리띠 고르기·벗기 — 걸어서 판매점 창구 앞에 있을 때만 (쓴 머리띠는 퇴장할 때까지 유지)
    private handleHeadbandSelect(client: Client, payload: unknown): HeadbandSelectResult {
        const player = this.getPlayerOrReject(client);
        const requested = (payload as { headband_id?: unknown } | null)?.headband_id;
        const headband_id = requested === HEADBAND_NONE ? HEADBAND_NONE : isHeadbandId(requested) ? requested : rejectRequest(ERROR_CODE.UNKNOWN_HEADBAND);
        if (player.ride_id !== "" || !isNearShop(this.movement.positionOf(player).x, this.movement.positionOf(player).z)) {
            rejectRequest(ERROR_CODE.SHOP_TOO_FAR);
        }
        player.headband = headband_id;
        return { headband_id };
    }

    // 채팅 — 글을 정리해 보낸 사람을 뺀 방 전체에 말풍선으로 알림 (너무 자주 보내면 거부)
    private handleChat(client: Client, payload: unknown): ChatResult {
        this.getPlayerOrReject(client);
        const text = normalizeChat(typeof payload === "object" && payload !== null ? (payload as { text?: unknown }).text : undefined);
        if (text === null) {
            rejectRequest(ERROR_CODE.INVALID_CHAT);
        }
        const now = this.clock.currentTime;
        const last = this.last_chat_at.get(client.sessionId);
        if (last !== undefined && now - last < CHAT_RULE.MIN_INTERVAL_MS) {
            rejectRequest(ERROR_CODE.CHAT_TOO_FAST);
        }
        this.last_chat_at.set(client.sessionId, now);
        const say: ChatSay = { session_id: client.sessionId, text };
        broadcastWire(this, SERVER_MESSAGE.CHAT_SAY, say, { except: client });
        return { text };
    }

    // CRAZY BUMP 조종 입력 — CRAZY BUMP에 타고 있는 사람의 것만 받음 (응답 없음)
    private handleCrazyBumpInput(client: Client, payload: unknown): void {
        const player = this.state.players.get(client.sessionId);
        if (player === undefined || player.ride_id !== RIDE_ID.CRAZY_BUMP || typeof payload !== "object" || payload === null) {
            return;
        }
        const { throttle, steer } = payload as Partial<CrazyBumpInputPayload>;
        if (typeof throttle !== "number" || typeof steer !== "number") {
            return;
        }
        this.crazy_bump_arena?.setInput(player.seat_index, throttle, steer, this.clock.currentTime / 1000);
    }

    // 방 시각(ms) — 클라이언트가 TIME_SYNC 로 맞추는 기준 시각
    private roomTime(): number {
        return Date.now() - this.created_at;
    }

    private getPlayerOrReject(client: Client): Player {
        const player = this.state.players.get(client.sessionId);
        if (player === undefined) {
            rejectRequest(ERROR_CODE.INVALID_PAYLOAD);
        }
        return player;
    }

    // 입구 게이트 근처 또는 기구 영역 가까이 (클라이언트 버튼 표시와 같은 규칙 — shared/rides.ts)
    private isNearRideGate(player: Player, ride_id: RideId): boolean {
        const position = this.movement.positionOf(player);
        return isNearRide(RIDES[ride_id], position.x, position.z);
    }

    // 플레이어가 앉아 있던 좌석을 비우고 탑승 정보 초기화
    private vacateSeat(player: Player): void {
        if (player.ride_id === RIDE_ID.CRAZY_BUMP) {
            // 내린 뒤에는 그 차가 다시 자동 주행
            this.crazy_bump_arena?.clearInput(player.seat_index);
        }
        const seat = this.state.rides.get(player.ride_id)?.seats[player.seat_index];
        if (seat !== undefined && seat.occupant_id === player.session_id) {
            seat.kind = SEAT_KIND.EMPTY;
            seat.occupant_id = "";
        }
        player.ride_id = "";
        player.seat_index = -1;
    }

    private isNameTaken(name: string): boolean {
        const key = nicknameKey(name);
        for (const taken_key of this.name_keys.values()) {
            if (taken_key === key) {
                return true;
            }
        }
        return false;
    }
}
