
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
            stops: [
                "서초아트자이아파트",
                "형촌마을입구"
            ]
        },

        "4435": {
            color: "#29954b",
            stops: [
                "서초아트자이아파트",
                "서초유스센터.서초아트자이",
                "형촌마을입구",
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

// 서울시 541번 노선 순번 48~60. 60번은 강남역 중앙차로 회차 정류장이다.
const northboundStops = [
    ["22288", "식유촌우면성당.서초호반써밋"],
    ["22347", "서초힐스아파트"],
    ["22286", "송동마을.서초힐스아파트"],
    ["22424", "네이처힐5단지"],
    ["22667", "성촌마을입구"],
    ["22604", "형촌마을입구"],
    ["22139", "서초아트자이아파트"],
    ["22140", "서초동삼성아파트"],
    ["22136", "서초역1번출구"],
    ["22103", "교대역2번출구"],
    ["22104", "서초동유원아파트"],
    ["22114", "롯데칠성"],
    ["22009", "신분당선강남역(중)"]
];

// 서울시 4435번 노선 순번 19~40. 같은 ARS를 다시 지나는 정류장도 순번으로 구분한다.
const racketStops = [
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

function matchingStops(stops, routeNumber) {
    const targets = CONFIG.routes[routeNumber].stops;

    return stops.filter(stop =>
        targets.some(target => {
            const name = normalizeName(stop.stationNm);

            return name.includes(
                normalizeName(target)
            );
        })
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

function arrivalTimes(arrival) {
    return {
        first: arrival?.arrmsg1 || "정보 없음",
        second: arrival?.arrmsg2 || "정보 없음"
    };
}

function availableItems(rows, normalize = value => value) {
    return rows === null ? Promise.reject(new Error("버스 데이터 조회 실패")) : normalize(rows);
}

// 9. 노선별 데이터 통합

async function loadBus(routeNumber, signal) {
    let routeId;
    let proxyData;
    try {
        if (busEndpoint) {
            proxyData = await fetchData(`${busEndpoint}/${routeNumber}`, signal);
        } else {
            routeId = await getRouteId(routeNumber, signal);
        }
    } catch {
        throw new Error("버스 노선 조회 실패 · API 연결 확인");
    }
    const metadata = busMetadata[routeNumber] ??= {};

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
    const targets = matchingStops(routeStops, routeNumber);
    const turnaroundId = routeStops.find(stop => stop.trnstnid)?.trnstnid ||
        (positions.status === "fulfilled" && positions.value.find(bus => bus.turnaroundId)?.turnaroundId);
    const isTurnaround = stop => stop.transYn === "Y" ||
        (turnaroundId && String(stop.station) === String(turnaroundId));
    const turnaround = Number(routeStops.find(isTurnaround)?.seq);
    if (stops.status === "fulfilled" && !targets.length) errors.push("관심 정류장 매칭 필요");
    const arrivalResults = await Promise.allSettled(targets.map(stop => {
        if (!proxyData) return getArrival(routeId, stop, signal);
        if (proxyData.arrivals === null) return Promise.reject(new Error("도착 정보 조회 실패"));
        // Some routes pass the same stop ID twice. The sequence identifies the correct direction.
        const arrival = proxyData.arrivals.find(row =>
            String(row.stId) === String(stop.station) && Number(row.staOrd) === Number(stop.seq));
        return arrivalTimes(arrival);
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
            second: result.status === "fulfilled" ? result.value.second : "다음 차량 정보 없음"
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
            ${escapeHTML(stop.first)}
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

function renderRacket({ routeStops = [], arrivals = [], buses = [], errors = [], demo = false } = {}) {
    const start = routeStops.find(stop => stop.arsId === racketStops[0][0]);
    const stopsBySequence = new Map(routeStops.map(stop => [Number(stop.seq), stop]));
    const arrivalsBySequence = new Map(arrivals.map(stop => [stop.sequence, stop]));
    const placed = new Set();

    const stopLabel = (seq, side, tag = "") => {
        const [arsId, name] = racketStops[seq - 1];
        const sequence = Number(start?.seq) + seq - 1;
        const officialStop = stopsBySequence.get(sequence);
        const verified = officialStop?.arsId === arsId;
        const arrival = verified ? arrivalsBySequence.get(sequence) : undefined;
        const vehicles = verified ? buses.filter(bus => bus.sequence === sequence) : [];
        vehicles.forEach(bus => placed.add(bus));
        return `<div class="racket-label racket-${side}" role="group" aria-label="${seq}번 정류장">
            <span class="stop-name">${escapeHTML(name)}</span>
            <span class="stop-id">ARS ${arsId}${tag ? ` · <strong>${tag}</strong>` : ""}</span>
            ${arrival ? `<div class="first-arrival">${escapeHTML(arrival.first)}</div>
            <div class="second-arrival">다음 차량 · ${escapeHTML(arrival.second)}</div>` : ""}
            ${vehicles.length ? `<div class="bus-vehicles">${vehicles.map(busChip).join("")}</div>` : ""}
        </div>`;
    };

    const trunk = racketStops.slice(0, 8).map((_, index) => {
        const left = index + 1;
        const right = racketStops.length - index;
        return `<li class="racket-row">
            ${stopLabel(left, "left", index === 0 ? "출발" : "")}
            <span class="racket-pair" aria-hidden="true"><span>${left}</span><span>${right}</span></span>
            ${stopLabel(right, "right", index === 0 ? "도착" : "")}
        </li>`;
    }).join("");

    // 시계방향으로 오른쪽을 내려가고 왼쪽으로 돌아온다.
    const loop = [0, 1, 2].map(index => {
        const right = 9 + index;
        const left = 14 - index;
        return `<div class="racket-row">
            ${stopLabel(left, "left")}
            <div class="racket-loop-nodes" aria-hidden="true"><span>${left}</span><span>${right}</span></div>
            ${stopLabel(right, "right")}
        </div>`;
    }).join("");

    const outside = buses.length - placed.size;
    const messages = [
        ...errors,
        demo && "정류장 노선도 · 가상 차량은 하단 지도에 표시",
        placed.size && "차량 번호는 서울시 API의 운행 순번에 따라 표시",
        outside && !demo && `표시 구간 밖 또는 순번 미확인 차량 ${outside}대`
    ].filter(Boolean);
    $("bus4435").innerHTML = `
        <div class="racket-diagram">
            <div class="racket-row racket-directions">
                <span class="racket-left">↓ 서초역 방면</span>
                <span class="racket-right">↑ 개포동 방면</span>
            </div>
            <ol class="racket-trunk" aria-label="양방향 본선, 1~8번 및 15~22번">${trunk}</ol>
            <div class="racket-loop" role="group" aria-label="시계방향 순환, 9번부터 14번">
                <div class="racket-loop-track" aria-hidden="true"><i></i><i></i><i></i></div>
                ${loop}
            </div>
            <p class="racket-loop-title">↻ 서초역·교대역 시계방향 순환</p>
        </div>
        ${messages.map(message => `<p class="description racket-message">${escapeHTML(message)}</p>`).join("")}`;
}

function renderNorthbound({ routeStops = [], arrivals = [], buses = [], errors = [], demo = false } = {}) {
    const container = $("bus541");
    const focusedARS = container.contains(document.activeElement) ? document.activeElement.dataset.ars : "";
    const terminus = routeStops.find(stop => stop.transYn === "Y" && stop.arsId === northboundStops.at(-1)[0]);
    const stopsBySequence = new Map(routeStops.map(stop => [Number(stop.seq), stop]));
    const arrivalsBySequence = new Map(arrivals.map(stop => [stop.sequence, stop]));
    const rows = northboundStops.map(([arsId, name], index) => {
        const last = index === northboundStops.length - 1;
        const sequence = Number(terminus?.seq) - (northboundStops.length - index - 1);
        const verified = stopsBySequence.get(sequence)?.arsId === arsId;
        const arrival = verified ? arrivalsBySequence.get(sequence) : undefined;
        const vehicles = verified ? buses.filter(bus => bus.sequence === sequence) : [];
        return `<li class="northbound-stop${last ? " northbound-terminus" : ""}">
            <span class="northbound-track" aria-hidden="true"><span>${index + 1}</span></span>
            <div class="northbound-info">
                ${last ? '<span class="northbound-tag">강남대로 중앙차로</span>' : ""}
                <div class="northbound-name">
                    <span class="stop-name">${escapeHTML(name)}</span>
                    <button type="button" class="northbound-copy" data-ars="${arsId}" aria-label="${escapeHTML(name)} ARS ${arsId} 복사">ARS ${arsId}</button>
                </div>
                ${index === 0 ? '<span class="stop-id">표시 구간 출발</span>' : ""}
                ${last ? '<span class="stop-id">도착·회차 지점</span>' : ""}
                ${arrival ? `<div class="first-arrival">${escapeHTML(arrival.first)}</div>
                    <div class="second-arrival">다음 차량 · ${escapeHTML(arrival.second)}</div>` : ""}
                ${vehicles.length ? `<div class="bus-vehicles">${vehicles.map(busChip).join("")}</div>` : ""}
            </div>
        </li>`;
    }).join("");
    const messages = [
        ...errors,
        demo && "정류장 노선도 · 가상 차량은 하단 지도에 표시"
    ].filter(Boolean);
    container.innerHTML = `<ol class="northbound-line">${rows}</ol>
        ${messages.map(message => `<p class="description racket-message">${escapeHTML(message)}</p>`).join("")}`;
    if (focusedARS) {
        container.querySelector(`[data-ars="${focusedARS}"]`)?.focus({ preventScroll: true });
    }
}

async function copyNorthboundARS(event) {
    const button = event.target.closest("[data-ars]");
    if (!button) return;
    const arsId = button.dataset.ars;
    const status = $("bus541CopyStatus");
    try {
        await navigator.clipboard.writeText(arsId);
        status.textContent = `ARS ${arsId} 복사됨`;
    } catch {
        status.textContent = `ARS ${arsId} 복사 실패`;
    }
}

const busLineRenderers = { "541": renderNorthbound, "4435": renderRacket };

function busChip(bus) {
    return `<span class="bus-chip">${escapeHTML(bus.number || bus.id || "번호 미확인")}</span>`;
}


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


// 17. 전체 데이터 동시 갱신

async function refreshAll() {
    if (document.hidden || (activeRefresh && !activeRefresh.signal.aborted)) return;
    const refresh = new AbortController();
    activeRefresh = refresh;
    $("refreshBtn").disabled = true;
    const mapMessages = [];
    if (busDemo) mapMessages.push("가상 차량·정류장 위치");
    if (mapUnavailable) mapMessages.push("지도를 불러오지 못했습니다.");
    $("mapNotice").textContent = mapMessages.join(" · ");
    $("mapNotice").hidden = mapMessages.length === 0;

    const demoLabel = busDemo && subwayDemo ? "DEMO · 가상 데이터"
        : busDemo ? "버스 가상 데이터"
            : subwayDemo ? "3호선 가상 데이터" : "";
    $("status").textContent = busDemo && subwayDemo
        ? "가상 데이터 갱신 중" : [demoLabel, "실시간 데이터 조회 중"].filter(Boolean).join(" · ");

    try {
        const subway = (subwayDemo ? Promise.resolve({ trains: demoSubway() }) : loadSubway(refresh.signal))
            .then(result => {
                if (!refresh.signal.aborted) {
                    const { trains } = result;
                    renderSubwayPause(result);
                    renderSubway(trains);
                    if (!trains.length) $("subwayLine").prepend("표시 구간 열차 정보 없음");
                }
                return result;
            }, error => {
                if (!refresh.signal.aborted) {
                    renderSubwayPause();
                    renderSubway([]);
                    $("subwayLine").prepend(error.message);
                }
                throw error;
            });

        const results = await Promise.allSettled([
            busDemo
                ? demoBus("541")
                : loadBus("541", refresh.signal),

            busDemo
                ? demoBus("4435")
                : loadBus("4435", refresh.signal),

            subway
        ]);

        if (refresh.signal.aborted) return;
        latestResults = results;
        const errors = [];

        ["541", "4435"].forEach((route, i) => {
            const result = results[i];

            if (result.status === "fulfilled") {
                renderBusMap(route, result.value);
                busLineRenderers[route](result.value);

                if (result.value.errors.length) {
                    errors.push(route);
                }

            } else {
                busLayers[route]?.clearLayers();
                routeLayers[route]?.clearLayers();
                stopLayers[route]?.clearLayers();

                const message = "조회 실패: " + result.reason.message;
                busLineRenderers[route]({ errors: [message] });

                errors.push(route);
            }
        });

        fitInterestStops(results);
        if (results[2].status === "rejected") errors.push("3호선");
        const subwayResult = results[2].status === "fulfilled" ? results[2].value : undefined;
        const subwayPauseStatus = subwayResult?.dailyLimit ? "3호선 오늘 조회 종료"
            : subwayResult?.scheduledPause ? "3호선 오전 6시 조회 시작" : "";

        const updated = (!subwayDemo && subwayResult && !subwayPauseStatus) ||
            (!busDemo && results.slice(0, 2).some(result => result.status === "fulfilled" && result.value.updated));
        if (updated || (busDemo && subwayDemo)) $("lastUpdated").textContent =
            "마지막 성공 " + new Date().toLocaleTimeString(
                "ko-KR",
                {
                    hour12: false,
                    hour: "2-digit",
                    minute: "2-digit",
                    second: "2-digit",
                    timeZone: "Asia/Seoul"
                }
            );

        const liveStatus = errors.length
            ? `${updated ? "일부 조회 실패" : "조회 실패"} · ${errors.join(", ")}`
            : subwayPauseStatus || (busDemo && subwayDemo) ? "" : "실시간 API 조회 완료";
        $("status").textContent = [demoLabel, liveStatus, subwayPauseStatus].filter(Boolean).join(" · ");

    } catch {
        $("status").textContent = "갱신 오류";

        // API 인증키가 콘솔에 출력되지 않도록 주의
    } finally {
        if (activeRefresh === refresh) {
            activeRefresh = undefined;
            $("refreshBtn").disabled = false;
        }
    }
}


// 18. 자동 갱신 제어

function startTimer() {
    clearInterval(timer);

    if (!document.hidden) {
        timer = setInterval(
            refreshAll,
            CONFIG.refreshInterval
        );
    }
}

function pause() {
    clearInterval(timer);
    activeRefresh?.abort();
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
    $("bus541").addEventListener("click", copyNorthboundARS);
    renderRacket();
    renderSubway([]);
    $("mapDetails").addEventListener("toggle", () => {
        if (!$("mapDetails").open || !map) return;
        map.invalidateSize({ pan: false });
        fitInterestStops(latestResults);
    });
    $("refreshBtn").addEventListener("click", refreshAll);
    refreshAll();
    startTimer();
});
