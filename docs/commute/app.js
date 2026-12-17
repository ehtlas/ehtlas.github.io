
/* ========================================
   My Commute V3
   GitHub Pages 기반 개인 교통 대시보드
======================================== */

// 1. 기본 설정

const CONFIG = {
    refreshInterval: 30000,

    mapCenter: [37.473, 127.025],
    mapZoom: 13,

    busBase:
        "https://ws.bus.go.kr/api/rest",

    subwayBase:
        "https://swopenapi.seoul.go.kr/api/subway",

    routes: {
        "541": {
            color: "#3474cf",
            stops: ["성촌마을입구"]
        },

        "4435": {
            color: "#29954b",
            stops: [
                "성촌마을입구",
                "서울교대사거리"
            ]
        }
    },

    subwayStations: [
        "압구정",
        "신사",
        "잠원",
        "고속터미널",
        "교대",
        "남부터미널",
        "양재",
        "매봉",
        "도곡",
        "대치"
    ]
};

// 서울시 541번 노선 순번 49~54.
const northboundStops = [
    ["22347", "서초힐스아파트"],
    ["22286", "송동마을.서초힐스아파트"],
    ["22424", "네이처힐5단지"],
    ["22667", "성촌마을입구"],
    ["22604", "형촌마을입구"],
    ["22139", "서초아트자이아파트"]
];

// 서울시 4435번 노선 순번 19~40. 같은 ARS를 다시 지나는 정류장도 순번으로 구분한다.
const bus4435Stops = [
    ["22277", "코오롱아파트.양재1동주민센터"],
    ["22279", "우면주공아파트.우면한라아파트"],
    ["22281", "서울AI허브.한국교원단체총연합회"],
    ["22667", "성촌마을입구"],
    ["22604", "형촌마을입구"],
    ["22285", "송동마을.서초힐스아파트"],
    ["22288", "식유촌우면성당.서초호반써밋"],
    ["22286", "송동마을.서초힐스아파트"],
    ["22139", "서초아트자이아파트"],
    ["22140", "서초동삼성아파트"],
    ["22136", "서초역1번출구"],
    ["22161", "교대역14번출구"],
    ["22159", "서울교대사거리"],
    ["22141", "서초유스센터.서초아트자이"],
    ["22285", "송동마을.서초힐스아파트"],
    ["22288", "식유촌우면성당.서초호반써밋"],
    ["22286", "송동마을.서초힐스아파트"],
    ["22424", "네이처힐5단지"],
    ["22283", "네이처힐3.4단지"],
    ["22282", "서울AI허브.한국교원단체총연합회"],
    ["22280", "우면주공아파트.양재1동주민센터"],
    ["22278", "우면코오롱아파트"]
];

const $ = id => document.getElementById(id);
function savedKey(name) {
    try {
        return localStorage.getItem(`ehtlas.commute.${name}`) || "";
    } catch {
        return "";
    }
}

const busKey = savedKey("busKey");
const subwayKey = savedKey("subwayKey");
const busEndpoint = document.querySelector('meta[name="commute-bus-endpoint"]').content;
const subwayEndpoint = document.querySelector('meta[name="commute-subway-endpoint"]').content;
const weatherEndpoint = document.querySelector('meta[name="commute-weather-endpoint"]').content;
const busDemo = !busEndpoint && !busKey;
const subwayDemo = !subwayEndpoint && !subwayKey;

let map;
const busLayers = {};
const routeLayers = {};
const stopLayers = {};
const routeCache = {};
const busMetadata = {};
let fittedStops = false;
let mapUnavailable = false;
let timer;
let busArrivalTimer;
let activeRefresh;
let latestResults = [];


// 2. 지도 초기화

function initMap() {
    if (!window.L) {
        mapUnavailable = true;
        $("busMap").hidden = true;
        return;
    }

    map = L.map("busMap").setView(
        CONFIG.mapCenter,
        CONFIG.mapZoom
    );

    L.tileLayer(
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
            maxZoom: 19,
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        }
    ).addTo(map);

    for (const route of Object.keys(CONFIG.routes)) {
        busLayers[route] = L.layerGroup().addTo(map);
        routeLayers[route] = L.layerGroup().addTo(map);
        stopLayers[route] = L.layerGroup().addTo(map);
    }
}


// 3. API 호출 공통 함수

async function fetchData(url, refreshSignal, readBody = response => response.json()) {
    // Follow-up requests must also stop when the page leaves the foreground.
    if (document.hidden || refreshSignal.aborted) {
        throw new DOMException("조회 중단", "AbortError");
    }

    const request = new AbortController();
    const cancel = () => request.abort();
    const timeout = setTimeout(cancel, 15000);
    refreshSignal.addEventListener("abort", cancel, { once: true });

    try {
        const response = await fetch(url, {
            cache: "no-store",
            redirect: "error",
            referrerPolicy: "no-referrer",
            signal: request.signal
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await readBody(response);
    } finally {
        clearTimeout(timeout);
        refreshSignal.removeEventListener("abort", cancel);
    }
}

async function readBusResponse(response) {
    const body = (await response.text()).trim();
    if (!body.startsWith("<")) return JSON.parse(body);

    const xml = new DOMParser().parseFromString(body, "application/xml");
    if (xml.querySelector("parsererror") || xml.documentElement.localName !== "ServiceResult") {
        throw new Error("버스 API XML 응답 오류");
    }

    return {
        msgHeader: {
            headerCd: xml.querySelector("msgHeader > headerCd")?.textContent.trim()
        },
        msgBody: {
            itemList: [...xml.querySelectorAll("msgBody > itemList")].map(item =>
                Object.fromEntries([...item.children].map(field => [field.localName, field.textContent.trim()]))
            )
        }
    };
}

async function busAPI(path, params, signal, { json = true } = {}) {
    if (!busKey) {
        throw new Error("버스 API 인증키 필요");
    }

    const url = new URL(`${CONFIG.busBase}/${path}`);

    url.searchParams.set(
        "serviceKey",
        busKey
    );

    if (json) url.searchParams.set("resultType", "json");

    for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value);
    }

    const data = await fetchData(url, signal, readBusResponse);

    const header = data.msgHeader;

    if (!header || !["0", "4"].includes(String(header.headerCd))) {
        throw new Error("버스 API 응답 오류");
    }

    const items = data.msgBody?.itemList;

    if (!items) return [];

    return Array.isArray(items) ? items : [items];
}


// 4. 버스 노선 ID 조회

async function getRouteId(routeNumber, signal) {
    if (routeCache[routeNumber]) {
        return routeCache[routeNumber];
    }

    const routes = await busAPI(
        "busRouteInfo/getBusRouteList",
        { strSrch: routeNumber },
        signal
    );

    const route = routes.find(
        item => String(item.busRouteNm) === routeNumber
    );

    if (!route) {
        throw new Error(`${routeNumber}번 노선 조회 실패`);
    }

    routeCache[routeNumber] = route.busRouteId;

    return route.busRouteId;
}


// 5. 실시간 버스 위치 조회

async function getBusPositions(routeId, signal) {
    const items = await busAPI(
        "buspos/getBusPosByRtid",
        { busRouteId: routeId },
        signal
    );
    return normalizePositions(items);
}

function normalizePositions(items) {
    return items.map(item => ({
        id: item.vehId,
        number: item.plainNo,
        lat: Number(item.gpsY),
        lng: Number(item.gpsX),
        sequence: Number(item.sectOrd),
        nextStopId: item.nextStId,
        turnaroundId: item.trnstnid,
        direction: item.sectOrd
            ? `방향 미확인 · 노선 순번 ${item.sectOrd}`
            : "방향 확인 필요"
    })).filter(item => item.id || item.number || hasCoordinates(item));
}


// 6. 버스 노선 경로 조회

async function getRoutePath(routeId, signal) {
    const items = await busAPI(
        "busRouteInfo/getRoutePath",
        { busRouteId: routeId },
        signal
    );
    return normalizePath(items);
}

function normalizePath(items) {
    return items.map(item => [
        Number(item.gpsY),
        Number(item.gpsX)
    ]).filter(point =>
        point.every(Number.isFinite) &&
        point[0] !== 0 &&
        point[1] !== 0
    );
}


// 7. 관심 정류장 검색

function normalizeName(value) {
    return String(value || "")
        .replace(/\s/g, "")
        .replace(/[·.,()]/g, "");
}

async function getRouteStops(routeId, signal) {
    const stops = await busAPI(
        "busRouteInfo/getStaionByRoute",
        { busRouteId: routeId },
        signal
    );

    return stops;
}

function getDirectionKey(sequence, turnaround) {
    if (!Number.isFinite(sequence) || sequence <= 0 || !turnaround) return "unknown";
    return sequence <= turnaround ? "out" : "back";
}

const directionLabels = { out: "회차점 방면", back: "기점 방면", unknown: "방향 미확인" };

function isBusArrivalStop(routeNumber, name) {
    const normalized = normalizeName(name);
    return CONFIG.routes[routeNumber].stops.some(target => normalizeName(target) === normalized);
}

function matchingStops(stops, routeNumber, turnaround) {
    return stops.filter(stop =>
        (routeNumber !== "541" || getDirectionKey(Number(stop.seq), turnaround) === "out") &&
        isBusArrivalStop(routeNumber, stop.stationNm)
    );
}


// 8. 정류장별 도착 예정 정보

async function getArrival(routeId, stop, signal) {
    if (!stop.station || !stop.seq) throw new Error("정류장 ID 확인 필요");
    const items = await busAPI(
        "arrive/getArrInfoByRoute",
        {
            stId: stop.station,
            busRouteId: routeId,
            ord: stop.seq
        },
        signal,
        { json: false }
    );

    return arrivalTimes(items[0]);
}

function arrivalTimes(arrival, sampledAt = performance.now()) {
    return {
        first: arrival?.arrmsg1 || "정보 없음",
        second: arrival?.arrmsg2 || "정보 없음",
        sampledAt
    };
}

function parseBusArrivalTime(text) {
    const match = text.match(/^\s*(?:(\d+)\s*분(?:\s*[:：]?\s*(\d+)\s*초)?|(\d+)\s*초)(?:\s*후)?(.*)$/);
    if (!match) return null;
    const [, minutes, seconds, secondsOnly, suffix] = match;
    return { minutes, seconds: seconds ?? secondsOnly, suffix: suffix.replace(/[:：]/g, "") };
}

function formatBusArrivalTime(text) {
    const time = parseBusArrivalTime(text);
    if (!time) return text.replace(/[:：]/g, "");
    const units = [
        time.minutes === undefined ? "" : `${time.minutes}m`,
        time.seconds === undefined ? "" : `${time.seconds}s`
    ].filter(Boolean).join(" ");
    return units + time.suffix;
}

function busArrivalRemaining(deadline, now) {
    const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
    const minutes = Math.floor(seconds / 60);
    return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

function renderBusArrivalTime(text, sampledAt) {
    const time = parseBusArrivalTime(text);
    if (!time || !Number.isFinite(sampledAt)) return escapeHTML(formatBusArrivalTime(text));
    const total = Number(time.minutes ?? 0) * 60 + Number(time.seconds ?? 0);
    const deadline = sampledAt + total * 1000;
    return `<span data-bus-arrival-deadline="${deadline}">${busArrivalRemaining(deadline, performance.now())}</span>${escapeHTML(time.suffix)}`;
}

function updateBusArrivalCountdowns() {
    const now = performance.now();
    const panel = $(activeTab === "tabMorning" ? "commuteMorning" : "commuteEvening");
    for (const scope of [panel, $("mapDetails")]) {
        for (const display of scope.querySelectorAll("[data-bus-arrival-deadline]")) {
            display.textContent = busArrivalRemaining(Number(display.dataset.busArrivalDeadline), now);
        }
    }
}

function availableItems(rows, normalize = value => value) {
    return rows === null ? Promise.reject(new Error("버스 데이터 조회 실패")) : normalize(rows);
}

// 9. 노선별 데이터 통합

async function loadBus(routeNumber, signal) {
    let routeId;
    let proxyData;
    let proxyReceivedAt;
    try {
        if (busEndpoint) {
            proxyData = await fetchData(`${busEndpoint}/${routeNumber}`, signal);
            proxyReceivedAt = performance.now();
        } else {
            routeId = await getRouteId(routeNumber, signal);
        }
    } catch {
        throw new Error("버스 노선 조회 실패 · API 연결 확인");
    }
    const metadata = busMetadata[routeNumber] ??= {};
    let sampledAt = null;
    if (Number.isFinite(proxyData?.arrivalsSampledAt) && Number.isFinite(proxyData.arrivalAgeMs)) {
        if (metadata.arrivalSample?.id !== proxyData.arrivalsSampledAt) {
            metadata.arrivalSample = { id: proxyData.arrivalsSampledAt, localTime: proxyReceivedAt - proxyData.arrivalAgeMs };
        }
        sampledAt = metadata.arrivalSample.localTime;
    }

    const [positions, path, stops] = await Promise.allSettled([
        proxyData ? availableItems(proxyData.positions, normalizePositions) : getBusPositions(routeId, signal),
        metadata.path ?? (proxyData ? availableItems(proxyData.path, normalizePath) : getRoutePath(routeId, signal)),
        metadata.stops ?? (proxyData ? availableItems(proxyData.stops) : getRouteStops(routeId, signal))
    ]);

    const errors = [];
    if (positions.status === "rejected") errors.push("차량 위치 조회 실패");
    if (path.status === "rejected") errors.push("노선 경로 조회 실패");
    else if (path.value.length) metadata.path = path.value;
    if (stops.status === "rejected") errors.push("정류장 조회 실패");
    else if (stops.value.length) metadata.stops = stops.value;

    const routeStops = metadata.stops ?? [];
    const turnaroundId = routeStops.find(stop => stop.trnstnid)?.trnstnid ||
        (positions.status === "fulfilled" && positions.value.find(bus => bus.turnaroundId)?.turnaroundId);
    const isTurnaround = stop => stop.transYn === "Y" ||
        (turnaroundId && String(stop.station) === String(turnaroundId));
    const turnaround = Number(routeStops.find(isTurnaround)?.seq);
    const targets = matchingStops(routeStops, routeNumber, turnaround);
    if (stops.status === "fulfilled" && !targets.length) errors.push("관심 정류장 매칭 필요");
    const arrivalResults = await Promise.allSettled(targets.map(stop => {
        if (!proxyData) return getArrival(routeId, stop, signal);
        if (proxyData.arrivals === null) return Promise.reject(new Error("도착 정보 조회 실패"));
        // Some routes pass the same stop ID twice. The sequence identifies the correct direction.
        const arrival = proxyData.arrivals.find(row =>
            String(row.stId) === String(stop.station) && Number(row.staOrd) === Number(stop.seq));
        return arrivalTimes(arrival, sampledAt);
    }));
    if (arrivalResults.some(result => result.status === "rejected")) errors.push("일부 도착 정보 조회 실패");
    const arrivals = targets.map((stop, index) => {
        const result = arrivalResults[index];
        const stopId = stop.arsId && stop.arsId !== "0" ? stop.arsId : stop.stationNo || stop.station;
        const sequence = Number(stop.seq);
        const directionKey = getDirectionKey(sequence, turnaround);
        return {
            name: stop.stationNm,
            sequence,
            directionKey,
            stopId,
            internalId: stop.station,
            direction: stop.direction || directionLabels[directionKey],
            lat: Number(stop.gpsY),
            lng: Number(stop.gpsX),
            first: result.status === "fulfilled" ? result.value.first : "조회 실패",
            second: result.status === "fulfilled" ? result.value.second : "다음 차량 정보 없음",
            sampledAt: result.value?.sampledAt
        };
    });
    return {
        buses: positions.status === "fulfilled"
            ? positions.value.map(bus => {
                const directionKey = getDirectionKey(bus.sequence, turnaround);
                return { ...bus, directionKey, direction: directionKey === "unknown" ? bus.direction : directionLabels[directionKey] };
            }) : [],
        path: metadata.path ?? [],
        routeStops,
        arrivals,
        errors,
        updated: positions.status === "fulfilled" || arrivalResults.some(result => result.status === "fulfilled")
    };
}


// 10. 지하철 실시간 위치 조회

async function loadSubway(signal) {
    const url = subwayEndpoint ||
        `${CONFIG.subwayBase}/${encodeURIComponent(subwayKey)}/json/realtimePosition/0/100/${encodeURIComponent("3호선")}`;

    let data;
    try {
        data = await fetchData(url, signal);
    } catch {
        throw new Error("지하철 API 연결 확인");
    }

    if (data.errorMessage?.code === "INFO-200") return { trains: [] };

    if (!Array.isArray(data.realtimePositionList)) {
        throw new Error("지하철 응답 확인 필요");
    }

    const states = {
        "0": "진입",
        "1": "도착",
        "2": "출발",
        "3": "전역 출발"
    };

    const trains = data.realtimePositionList.map(train => ({
        id: train.trainNo,

        station: train.statnNm,

        direction: { "0": "up", "1": "down" }[train.updnLine],

        state: states[train.trainSttus] || "상태 미상",

        destination: train.statnTnm || ""
    })).filter(train =>
        CONFIG.subwayStations.includes(train.station) && train.direction
    );
    return { trains, dailyLimit: data.dailyLimit, scheduledPause: data.scheduledPause };
}

function renderSubwayPause({ dailyLimit, scheduledPause } = {}) {
    const notice = $("subwayLimitNotice");
    const pause = dailyLimit ?? scheduledPause;
    notice.hidden = !pause;
    const message = dailyLimit
        ? `오늘 3호선 조회를 종료했습니다. 일일 한도(${dailyLimit.calls}회)에 도달했으며 내일 오전 6시(서울 시간)에 다시 시작합니다.`
        : scheduledPause ? "3호선은 오늘 오전 6시(서울 시간)부터 조회를 시작합니다." : "";
    const last = pause?.fetchedAt ? " 아래는 마지막 열차 정보입니다." : "";
    if (notice.textContent !== message + last) notice.textContent = message + last;
}


// 11. 안전한 HTML 문자열 처리

function escapeHTML(value) {
    const span = document.createElement("span");
    span.textContent = String(value ?? "");
    return span.innerHTML;
}


// 12. 지도에 버스 표시

function renderBusMap(routeNumber, data) {
    if (!map) return;

    const color = CONFIG.routes[routeNumber].color;

    const busLayer = busLayers[routeNumber];
    const routeLayer = routeLayers[routeNumber];

    if (data.buses !== null) {
        busLayer.clearLayers();

        for (const bus of data.buses.filter(hasCoordinates)) {
            const icon = L.divIcon({
                className: "",
                html: `
                    <div class="bus-marker route-${routeNumber}">
                        ${routeNumber}
                    </div>
                `,
                iconSize: [48, 28],
                iconAnchor: [24, 14]
            });

            L.marker(
                [bus.lat, bus.lng],
                { icon, title: `${routeNumber}번 · ${bus.number || bus.id || "차량 번호 미확인"} · ${bus.direction}` }
            ).bindPopup(`
                <b>${routeNumber}번</b><br>
                차량: ${escapeHTML(bus.number || bus.id || "번호 미확인")}<br>
                ${escapeHTML(bus.direction)}
            `).addTo(busLayer);
        }
    }

    if (data.path !== null) {
        routeLayer.clearLayers();

        if (data.path.length > 1) {
            L.polyline(data.path, {
                color,
                weight: 4,
                opacity: 0.65
            }).addTo(routeLayer);
        }

    }

    stopLayers[routeNumber].clearLayers();
    for (const stop of data.arrivals.filter(hasCoordinates)) {
        L.circleMarker([stop.lat, stop.lng], {
            radius: 6,
            color,
            fillColor: "white",
            fillOpacity: 1,
            weight: 3
        }).bindPopup(`
            <b>${escapeHTML(stop.name)}</b><br>
            ${routeNumber}번 · ${escapeHTML(stop.direction)}<br>
            ${renderBusArrivalTime(stop.first, stop.sampledAt)}
        `).addTo(stopLayers[routeNumber]);
    }
}

function hasCoordinates(stop) {
    return Number.isFinite(stop.lat) && Number.isFinite(stop.lng) &&
        stop.lat !== 0 && stop.lng !== 0;
}

function fitInterestStops(results) {
    if (!map || fittedStops || !$("mapDetails").open) return;
    const points = results.slice(0, 2).flatMap(result => result.status === "fulfilled"
        ? result.value.arrivals.filter(hasCoordinates).map(stop => [stop.lat, stop.lng])
        : []);
    if (!points.length) return;
    map.fitBounds(points, { padding: [32, 32], maxZoom: 15 });
    fittedStops = true;
}


// 13. 버스 도착 정보 표시

function renderBusArrivals(routeNumber, arrivals) {
    if (!arrivals.length) return "";
    return `<section class="bus-arrivals" aria-label="버스 도착 시간">
        <ul>${arrivals.map(({ name, first, second, sampledAt }) => `<li>
            <span class="bus-arrival-route">${routeNumber}번</span>
            <div class="bus-arrival-stop">
                <span class="stop-name">${escapeHTML(name)}</span>
                <div class="bus-arrival-times">
                    <span class="first-arrival">${renderBusArrivalTime(first, sampledAt)}</span>
                    <span class="second-arrival">다음 ${renderBusArrivalTime(second, sampledAt)}</span>
                </div>
            </div>
        </li>`).join("")}</ul>
    </section>`;
}

function getDiagramStops(routeNumber, stops, routeStops, buses) {
    const start = routeStops.find(stop => stop.arsId === stops[0][0]);
    const stopsBySequence = new Map(routeStops.map(stop => [Number(stop.seq), stop]));
    return stops.map(([arsId, name], index) => {
        const sequence = Number(start?.seq) + index;
        const verified = stopsBySequence.get(sequence)?.arsId === arsId;
        const vehicleNumbers = verified
            ? buses.filter(bus => bus.sequence === sequence)
                .map(bus => String(bus.number ?? "").trim().replace(/^서울\s*/, ""))
                .filter(Boolean)
            : [];
        return { name, vehicleNumbers, hasArrivalInfo: isBusArrivalStop(routeNumber, name) };
    });
}

function renderBusStopLine(diagramId, stops, start = 1) {
    const diagram = $(diagramId);
    if (!diagram.firstElementChild) {
        diagram.innerHTML = `<ol class="bus-route-line" start="${start}" style="--bus-stop-count: ${stops.length}">
            ${stops.map(({ name, hasArrivalInfo }, index) => {
                const number = start + index;
                const nameId = `${diagramId}-stop-${number}`;
                return `<li class="bus-route-stop${hasArrivalInfo ? " bus-route-arrival-stop" : ""}">
                    <div class="bus-vehicles" title="운행 순번에 해당하는 정류장 구간의 차량"></div>
                    <div class="bus-route-track">
                        <button type="button" class="bus-stop-toggle" aria-expanded="false" aria-controls="${nameId}" aria-labelledby="${nameId}">
                            <span aria-hidden="true">${number}</span>
                        </button>
                    </div>
                    <span id="${nameId}" class="stop-name bus-stop-name" hidden>${escapeHTML(name)}</span>
                </li>`;
            }).join("")}
        </ol>`;
        diagram.addEventListener("click", event => {
            const button = event.target.closest(".bus-stop-toggle");
            if (!button) return;
            const openButton = diagram.querySelector('.bus-stop-toggle[aria-expanded="true"]');
            if (openButton) {
                openButton.setAttribute("aria-expanded", "false");
                $(openButton.getAttribute("aria-controls")).hidden = true;
            }
            if (button !== openButton) {
                button.setAttribute("aria-expanded", "true");
                $(button.getAttribute("aria-controls")).hidden = false;
            }
        });
    }

    diagram.querySelectorAll(".bus-vehicles").forEach((lane, index) => {
        const chips = stops[index].vehicleNumbers
            .map(number => `<span class="bus-chip">${escapeHTML(number)}</span>`).join("");
        if (lane.innerHTML !== chips) lane.innerHTML = chips;
    });
}

function renderBus4435({ routeStops = [], arrivals = [], buses = [], errors = [], demo = false } = {}) {
    const stops = getDiagramStops("4435", bus4435Stops, routeStops, buses);
    // 가는 편은 회차 정류장(서초역1번출구) 직전인 서초동삼성아파트까지만 표시한다.
    const returnStart = 11;
    const morningStart = returnStart - 2;
    const morningEnd = 19; // 표시 순번 19번 네이처힐3.4단지까지 포함한다.
    const directions = [
        { key: "out", id: "bus4435Outbound", stops: stops.slice(0, returnStart - 1), start: 1 },
        { key: "back", id: "bus4435Inbound", stops: stops.slice(morningStart, morningEnd), start: morningStart + 1 }
    ];
    for (const direction of directions) {
        renderBusStopLine(`${direction.id}Diagram`, direction.stops, direction.start);
        const messages = [
            ...errors,
            demo && "정류장 노선도 · 가상 차량은 하단 지도에 표시"
        ].filter(Boolean);
        $(`${direction.id}Details`).innerHTML = `
            ${demo ? "" : renderBusArrivals("4435", arrivals.filter(stop => stop.directionKey === direction.key))}
            ${messages.map(message => `<p class="description bus-route-message">${escapeHTML(message)}</p>`).join("")}`;
    }
}

function renderNorthbound({ routeStops = [], arrivals = [], buses = [], errors = [], demo = false } = {}) {
    const stops = getDiagramStops("541", northboundStops, routeStops, buses);
    const messages = [
        ...errors,
        demo && "정류장 노선도 · 가상 차량은 하단 지도에 표시"
    ].filter(Boolean);
    renderBusStopLine("bus541Diagram", stops);
    $("bus541Details").innerHTML = `
        ${demo ? "" : renderBusArrivals("541", arrivals)}
        ${messages.map(message => `<p class="description bus-route-message">${escapeHTML(message)}</p>`).join("")}`;
}

const busLineRenderers = { "541": renderNorthbound, "4435": renderBus4435 };

// 14. 지하철 노선도 표시

function renderSubway(trains) {
    const trainHTML = train => `
        <span class="train">
            ${escapeHTML(train.id)}
            ${escapeHTML(train.state)}
            ${train.destination ? `<br>${escapeHTML(train.destination)}행` : ""}
        </span>
    `;

    const container = $("subwayLine");
    const firstRender = !container.querySelector(".station-strip");
    const left = container.scrollLeft;
    const stations = CONFIG.subwayStations.map(station => {
            const highlighted = station === "교대" || station === "남부터미널";

            const up = trains.filter(train =>
                train.station === station &&
                train.direction === "up"
            );

            const down = trains.filter(train =>
                train.station === station &&
                train.direction === "down"
            );

            return `
                <li class="station-column" data-station="${station}">
                    <div class="station-vehicles" aria-label="압구정 방면">
                        ${up.map(trainHTML).join("")}
                    </div>

                    <div class="station-track stop-name${highlighted ? " station-highlight" : ""}">
                        ${station}
                    </div>

                    <div class="station-vehicles" aria-label="대치 방면">
                        ${down.map(trainHTML).join("")}
                    </div>
                </li>
            `;
        }).join("");
    container.innerHTML = `<ol class="station-strip">${stations}</ol>`;
    container.scrollLeft = left;

    if (firstRender) {
        requestAnimationFrame(() => {
            if (container.scrollLeft !== 0) return;
            const start = container.querySelector('[data-station="교대"]');
            const end = container.querySelector('[data-station="대치"]');
            const bounds = container.getBoundingClientRect();
            if (end.getBoundingClientRect().right > bounds.right) {
                container.scrollLeft = start.getBoundingClientRect().left - bounds.left;
            }
        });
    }
}


// 15. 가상 버스 데이터
// 실제 지리 및 정류장 좌표가 아님.

function demoBus(routeNumber) {
    const demoPath = [
        [37.450, 127.035],
        [37.457, 127.032],
        [37.468, 127.026],
        [37.480, 127.019],
        [37.493, 127.014]
    ];

    const offset = routeNumber === "541" ? 0 : 0.008;

    const path = demoPath.map(([lat, lng]) => [
        lat,
        lng + offset
    ]);

    const phase = Math.floor(Date.now() / 30000);

    const buses = [0, 1, 2].map((_, i) => {
        const reverse = i % 2 === 1;
        const index = reverse
            ? path.length - 1 - (phase % (path.length - 1))
            : (phase + i * 2) % path.length;
        const [lat, lng] = reverse
            ? path[index].map((coordinate, axis) => (coordinate + path[index - 1][axis]) / 2)
            : path[index];

        return {
            id: `DEMO-${i + 1}`,
            number: `가상 차량 ${i + 1}`,
            lat,
            lng,
            sequence: reverse
                ? CONFIG.routes[routeNumber].stops.length + 1 + phase % CONFIG.routes[routeNumber].stops.length
                : 1 + (phase + i) % CONFIG.routes[routeNumber].stops.length,
            directionKey: reverse ? "back" : "out",
            direction: reverse ? "가상 방향 B" : "가상 방향 A"
        };
    });

    const arrivals =
        CONFIG.routes[routeNumber].stops.flatMap(
            (name, i) => {

                const index = Math.min(i * 2, 4);

                return ["방향 A", "방향 B"].map(
                    (direction, j) => ({
                        name,
                        direction,
                        sequence: j ? CONFIG.routes[routeNumber].stops.length * 2 - i : i + 1,
                        directionKey: j ? "back" : "out",
                        first: `${3 + i * 3 + j}분`,
                        second: `${11 + i * 2 + j}분`,
                        lat: path[index][0],
                        lng: path[index][1] + (j ? 0.00035 : -0.00035)
                    })
                );
            }
        );

    return {
        buses,
        path,
        arrivals,
        errors: [],
        updated: true,
        demo: true
    };
}


// 16. 가상 지하철 데이터

function demoSubway() {
    const phase = Math.floor(Date.now() / 30000);

    return Array.from({ length: 6 }, (_, i) => {
        const index = (phase + i * 3) % CONFIG.subwayStations.length;

        return {
            id: `D${i + 1}`,

            station: CONFIG.subwayStations[index],

            direction: i % 2 === 0
                ? "up" : "down",

            state: ["진입", "도착", "출발"][i % 3]
        };
    });
}


// 17. 선택한 탭의 데이터 갱신

async function refreshBusData(signal) {
    const mapMessages = [];
    if (busDemo) mapMessages.push("가상 차량·정류장 위치");
    if (mapUnavailable) mapMessages.push("지도를 불러오지 못했습니다.");
    $("mapNotice").textContent = mapMessages.join(" · ");
    $("mapNotice").hidden = mapMessages.length === 0;

    const routes = ["541", "4435"];
    const results = await Promise.allSettled(routes.map(route =>
        busDemo ? demoBus(route) : loadBus(route, signal)
    ));
    if (signal.aborted) return;
    latestResults = results;
    const errors = [];
    routes.forEach((route, index) => {
        const result = results[index];
        if (result.status === "fulfilled") {
            renderBusMap(route, result.value);
            busLineRenderers[route](result.value);
            if (result.value.errors.length) errors.push(route);
        } else {
            busLayers[route]?.clearLayers();
            routeLayers[route]?.clearLayers();
            stopLayers[route]?.clearLayers();
            busLineRenderers[route]({ errors: ["조회 실패: " + result.reason.message] });
            errors.push(route);
        }
    });
    fitInterestStops(results);
    const updated = results.some(result => result.status === "fulfilled" && result.value.updated);
    return { errors, updated };
}

async function refreshSubwayData(signal) {
    try {
        const result = subwayDemo ? { trains: demoSubway() } : await loadSubway(signal);
        if (signal.aborted) return;
        renderSubwayPause(result);
        renderSubway(result.trains);
        if (!result.trains.length) $("subwayLine").prepend("표시 구간 열차 정보 없음");
        const pauseStatus = result.dailyLimit ? "3호선 오늘 조회 종료"
            : result.scheduledPause ? "3호선 오전 6시 조회 시작" : "";
        return { errors: [], updated: !pauseStatus, pauseStatus };
    } catch (error) {
        if (signal.aborted) return;
        renderSubwayPause();
        renderSubway([]);
        $("subwayLine").prepend(error.message);
        return { errors: ["3호선"], updated: false };
    }
}

let activeTab = "tabMorning";

// 출근 탭에서 교통 데이터와 별도로 5분마다 날씨를 확인한다.
let weatherRequest;
let weatherData;
let weatherCheckedAt = 0;
let weatherRetryAt = 0;

const weatherNumber = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });

function weatherToday(now = Date.now()) {
    return new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10).replaceAll("-", "");
}

function commuteWeatherCondition(data, now) {
    const hour = new Date(now + 9 * 60 * 60 * 1000).getUTCHours();
    const forecast = data.today.hours?.reduce((best, slot) =>
        !best || Math.abs(slot.hour - hour) < Math.abs(best.hour - hour) ? slot : best, null);
    const observed = data.current?.date === data.todayKey && Number(data.current.time?.slice(0, 2)) === hour
        ? data.current.pty : undefined;
    const precipitation = observed ?? forecast?.pty;
    if ([2, 6].includes(precipitation)) return { kind: "snow", icon: "❄", label: "비·눈" };
    if ([3, 7].includes(precipitation)) return { kind: "snow", icon: "❄", label: "눈" };
    if ([1, 4, 5].includes(precipitation)) return { kind: "rain", icon: "☂", label: precipitation === 4 ? "소나기" : "비" };
    if (forecast?.sky === 1) return { kind: "clear", icon: "☀", label: "맑음" };
    if (forecast?.sky === 3) return { kind: "cloud", icon: "⛅", label: "구름 많음" };
    if (forecast?.sky === 4) return { kind: "cloud", icon: "☁", label: "흐림" };
    return { kind: "", icon: "", label: "" };
}

function renderCommuteWeather(data, now = Date.now()) {
    const condition = data ? commuteWeatherCondition(data, now) : { kind: "", icon: "", label: "" };
    $("commuteWeather").dataset.weather = condition.kind;
    $("weatherIcon").textContent = condition.icon;
    $("weatherIcon").hidden = !condition.icon;
    $("weatherCondition").textContent = condition.label;
    $("weatherCondition").hidden = !condition.label;

    for (const [field, suffix] of [["max", "High"], ["min", "Low"]]) {
        const value = data?.today[field];
        const yesterday = data?.yesterday?.[field];
        $(`weather${suffix}`).textContent = Number.isFinite(value) ? `${weatherNumber.format(value)}°` : "—";
        const comparison = $(`weather${suffix}Delta`);
        comparison.hidden = !Number.isFinite(value) || !Number.isFinite(yesterday);
        if (!comparison.hidden) {
            const difference = Math.round((value - yesterday) * 10) / 10;
            comparison.textContent = difference
                ? `어제보다 ${weatherNumber.format(Math.abs(difference))}° ${difference > 0 ? "높음" : "낮음"}`
                : "어제와 같음";
        } else {
            comparison.textContent = "";
        }
    }

    const notes = [];
    const yesterday = data?.yesterday;
    if (yesterday?.count) {
        const partial = yesterday.count < yesterday.expected ? ` · ${yesterday.count}/${yesterday.expected}개 수신` : "";
        notes.push(`어제 비교는 서초 관측 06~21시 기준${partial}`);
    } else if (data) {
        notes.push("어제 관측 자료 없음");
    }
    if (data?.today.rangeType === "available") notes.push("오늘은 수신된 예보 시간대 기준");
    $("weatherNote").textContent = notes.join(" · ");
    $("weatherNote").hidden = !notes.length;
}

async function refreshCommuteWeather(force) {
    if (document.hidden || activeTab !== "tabMorning" || (weatherRequest && !weatherRequest.signal.aborted)) return;
    const now = Date.now();
    if (weatherData && weatherData.todayKey !== weatherToday(now)) {
        weatherData = undefined;
        weatherCheckedAt = weatherRetryAt = 0;
        renderCommuteWeather();
    }
    if (!force && (now < weatherRetryAt || (weatherData && now - weatherCheckedAt < 300_000))) return;

    const controller = new AbortController();
    weatherRequest = controller;
    const status = $("weatherStatus");
    if (!weatherData) status.textContent = "날씨를 불러오는 중";
    try {
        const data = await fetchData(weatherEndpoint, controller.signal);
        if (controller.signal.aborted) return;
        if (!data.today || data.todayKey !== weatherToday()) throw new Error("오늘 날씨 미수신");
        weatherData = data;
        weatherCheckedAt = Date.now();
        weatherRetryAt = 0;
        renderCommuteWeather(data);
        status.textContent = "";
    } catch {
        if (controller.signal.aborted) return;
        weatherRetryAt = Date.now() + 60_000;
        status.textContent = weatherData ? "날씨 갱신 실패 · 마지막 수신 자료" : "날씨를 불러오지 못했습니다";
    } finally {
        if (weatherRequest === controller) weatherRequest = undefined;
    }
}

async function refreshAll() {
    if (document.hidden || (activeRefresh && !activeRefresh.signal.aborted)) return;
    const refresh = new AbortController();
    activeRefresh = refresh;
    $("refreshBtn").disabled = true;

    const outing = activeTab === "tabOuting";
    const demo = outing ? subwayDemo : busDemo;
    $("status").textContent = demo ? "가상 데이터 갱신 중" : "실시간 데이터 조회 중";
    refreshCommuteWeather(false);

    try {
        const result = await (outing ? refreshSubwayData(refresh.signal) : refreshBusData(refresh.signal));
        if (refresh.signal.aborted) return;
        const { errors, updated, pauseStatus } = result;
        if (updated) $("lastUpdated").textContent =
            (demo ? "마지막 갱신 " : "마지막 성공 ") + new Date().toLocaleTimeString(
                "ko-KR",
                {
                    hour12: false,
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    timeZone: "Asia/Seoul"
                }
            );

        $("status").textContent = errors.length
            ? `${updated ? "일부 조회 실패" : "조회 실패"} · ${errors.join(", ")}`
            : pauseStatus || (demo ? "DEMO · 가상 데이터" : "실시간 API 조회 완료");
    } catch {
        if (!refresh.signal.aborted) $("status").textContent = "갱신 오류";
    } finally {
        if (activeRefresh === refresh) {
            activeRefresh = undefined;
            $("refreshBtn").disabled = false;
        }
    }
}

function initCommuteTabs() {
    const tablist = $("commuteTabs");
    const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));
    tablist.addEventListener("click", event => {
        const selected = event.target.closest('[role="tab"]');
        if (!selected) return;
        const changed = selected.id !== activeTab;
        activeTab = selected.id;
        for (const tab of tabs) {
            const active = tab === selected;
            tab.setAttribute("aria-selected", String(active));
            tab.tabIndex = active ? 0 : -1;
            $(tab.getAttribute("aria-controls")).hidden = !active;
        }
        if (!changed) return;
        const mapDetails = $("mapDetails");
        mapDetails.hidden = activeTab === "tabOuting";
        if (!mapDetails.hidden && mapDetails.open) map?.invalidateSize({ pan: false });
        $("lastUpdated").textContent = "갱신 기록 없음";
        pause();
        refreshAll();
        startTimer();
    });

    tablist.addEventListener("keydown", event => {
        const index = tabs.indexOf(event.target);
        const last = tabs.length - 1;
        const next = {
            ArrowLeft: index === 0 ? last : index - 1,
            ArrowRight: index === last ? 0 : index + 1,
            Home: 0,
            End: last
        }[event.key];
        if (index < 0 || next === undefined) return;
        event.preventDefault();
        tabs.forEach((tab, i) => { tab.tabIndex = i === next ? 0 : -1; });
        tabs[next].focus();
    });
}


// 18. 자동 갱신 제어

function startTimer() {
    clearInterval(timer);
    clearInterval(busArrivalTimer);

    if (!document.hidden) {
        timer = setInterval(
            refreshAll,
            CONFIG.refreshInterval
        );
        if (activeTab !== "tabOuting") {
            updateBusArrivalCountdowns();
            busArrivalTimer = setInterval(updateBusArrivalCountdowns, 1000);
        }
    }
}

function pause() {
    clearInterval(timer);
    clearInterval(busArrivalTimer);
    activeRefresh?.abort();
    weatherRequest?.abort();
}

document.addEventListener(
    "visibilitychange",
    () => {
        if (document.hidden) {
            pause();
        } else {
            refreshAll();
            startTimer();
        }
    }
);
window.addEventListener("pagehide", pause);
window.addEventListener("pageshow", event => {
    if (event.persisted) {
        refreshAll();
        startTimer();
    }
});


// 19. 웹사이트 실행

document.addEventListener("DOMContentLoaded", () => {
    initMap();
    renderNorthbound();
    renderBus4435();
    initCommuteTabs();
    $("mapDetails").addEventListener("toggle", () => {
        if (!$("mapDetails").open || !map) return;
        map.invalidateSize({ pan: false });
        fitInterestStops(latestResults);
    });
    $("refreshBtn").addEventListener("click", () => {
        refreshCommuteWeather(true);
        refreshAll();
    });
    refreshAll();
    startTimer();
});
