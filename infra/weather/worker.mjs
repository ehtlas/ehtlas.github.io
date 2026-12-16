export const seocho = { name: "서울 서초", nx: 61, ny: 125, midTa: "11B10101", midLand: "11B00000", station: 401, stationName: "서초 AWS" };
const HOUR = 3600000;
const DAY = 24 * HOUR;
const AWS_START = 6;
const AWS_END = 21;
const AWS_HOURS = AWS_END - AWS_START + 1;
export const kst = date => new Date(date.getTime() + 9 * HOUR);
export const dayKey = date => date.toISOString().slice(0, 10).replaceAll("-", "");
const hourKey = date => String(date.getUTCHours()).padStart(2, "0") + "00";
export function issueTime(now, type) {
    // Allow for publication delay, including the date rollover before 02:10 KST.
    const date = kst(new Date(now.getTime() - (type === "short" ? 15 : 45) * 60000));
    date.setUTCMinutes(0, 0, 0);
    if (type === "short") {
        while (![2, 5, 8, 11, 14, 17, 20, 23].includes(date.getUTCHours())) date.setTime(date.getTime() - HOUR);
    }
    return { base_date: dayKey(date), base_time: type === "ultra" ? hourKey(date).slice(0, 2) + "30" : hourKey(date) };
}
export function midIssueTime(now) {
    const local = kst(now);
    const issue = new Date(local);
    issue.setUTCHours(18, 0, 0, 0);
    if (issue > local) issue.setTime(issue.getTime() - DAY);
    return dayKey(issue) + "1800";
}
export function number(value) {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    const n = Number(value);
    return Number.isFinite(n) && n > -90 ? n : null;
}
export function parseAws(text, station, timestamp) {
    for (const line of text.split(/\r?\n/)) {
        const [time, id, rawTemp, offset] = line.trim().split(/\s+/);
        if (time !== timestamp || Number(id) !== station || offset === undefined || Number(offset) !== 0) continue;
        const temp = number(rawTemp);
        if (temp !== null && temp > -80 && temp < 60) return { temp };
    }
    throw new Error("aws_empty");
}
async function cached(cacheUrl, seconds, load) {
    const cache = globalThis.caches?.default;
    const hit = await cache?.match(cacheUrl);
    if (hit) return hit.json();
    const data = await load();
    await cache?.put(cacheUrl, Response.json(data, { headers: { "Cache-Control": `public, max-age=${seconds}` } }));
    return data;
}
class KmaError extends Error {}
class WeatherUnavailable extends Error {
    constructor(warnings) {
        super("upstream_unavailable");
        this.warnings = warnings;
    }
}
const failureCode = result => result.reason instanceof KmaError ? result.reason.message : "processing_error";

async function upstream(path, params, key, timeout = 7000) {
    const url = new URL(`https://apihub.kma.go.kr/api/${path}`);
    url.search = new URLSearchParams({ ...params, authKey: key });
    // Keep the API key on the original HTTPS request even if KMA returns a redirect.
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "manual" }).catch(error => {
        throw new KmaError(error.name === "TimeoutError" ? "timeout" : "connection_error");
    });
    if (!response.ok) throw new KmaError(`http_${response.status}`);
    return response;
}
async function forecastItems(service, operation, params, key, origin, ttl) {
    return cached(`${origin}/cache/${operation}?${new URLSearchParams(params)}`, ttl, async () => {
        const response = await upstream(`typ02/openApi/${service}/${operation}`, params, key);
        const data = await response.json().catch(() => { throw new KmaError("invalid_json"); });
        const items = data.response?.body?.items?.item;
        const code = data.response?.header?.resultCode;
        if (typeof code === "string" && /^\d{2}$/.test(code) && code !== "00") throw new KmaError(`kma_${code}`);
        if (code !== "00" || !Array.isArray(items) || !items.length) throw new KmaError("forecast_empty");
        return items;
    });
}
function forecast(operation, base, location, key, origin, ttl = 300) {
    return forecastItems("VilageFcstInfoService_2.0", operation, {
        ...base, nx: location.nx, ny: location.ny, pageNo: 1, numOfRows: 2000, dataType: "JSON"
    }, key, origin, ttl);
}
function midForecast(operation, regId, tmFc, key, origin) {
    return forecastItems("MidFcstInfoService", operation, {
        regId, tmFc, pageNo: 1, numOfRows: 10, dataType: "JSON"
    }, key, origin, 3600);
}
function groupForecast(items) {
    const slots = new Map();
    for (const item of items) {
        const id = item.fcstDate + item.fcstTime;
        if (!slots.has(id)) slots.set(id, { date: item.fcstDate, hour: Number(item.fcstTime.slice(0, 2)) });
        slots.get(id)[item.category] = item.fcstValue;
    }
    return [...slots.values()].sort((a, b) => a.date.localeCompare(b.date) || a.hour - b.hour);
}
function range(values) {
    const valid = values.filter(v => v !== null);
    return valid.length ? { min: Math.min(...valid), max: Math.max(...valid) } : { min: null, max: null };
}
function dayForecast(slots, date) {
    const hours = slots.filter(s => s.date === date);
    const extrema = range(hours.map(s => number(s.TMP)));
    const low = hours.map(s => number(s.TMN)).find(n => n !== null);
    const high = hours.map(s => number(s.TMX)).find(n => n !== null);
    return { date, min: low ?? extrema.min, max: high ?? extrema.max,
        rangeType: low !== undefined && high !== undefined ? "daily" : "available",
        pop: range(hours.map(s => number(s.POP))).max,
        hours: hours.map(s => ({ hour: s.hour, temp: number(s.TMP), sky: number(s.SKY), pty: number(s.PTY),
            pop: number(s.POP), humidity: number(s.REH), wind: number(s.WSD), rain: s.PCP ?? null })) };
}
const fulfilled = (result, fallback) => result.status === "fulfilled" ? result.value : fallback;

export async function weekWeather(key, origin, now = new Date()) {
    const local = kst(now);
    const dates = Array.from({ length: 7 }, (_, index) => dayKey(new Date(local.getTime() + index * DAY)));
    const base = issueTime(now, "short");
    const midIssue = midIssueTime(now);
    const midDate = Date.UTC(Number(midIssue.slice(0, 4)), Number(midIssue.slice(4, 6)) - 1, Number(midIssue.slice(6, 8)));
    const [shortResult, temperatureResult, landResult] = await Promise.allSettled([
        forecast("getVilageFcst", base, seocho, key, origin),
        midForecast("getMidTa", seocho.midTa, midIssue, key, origin),
        midForecast("getMidLandFcst", seocho.midLand, midIssue, key, origin)
    ]);
    const slots = groupForecast(fulfilled(shortResult, []));
    const temperature = fulfilled(temperatureResult, [])[0] ?? {};
    const land = fulfilled(landResult, [])[0] ?? {};
    const days = dates.map((date, index) => {
        const day = { date, weekday: "일월화수목금토"[(local.getUTCDay() + index) % 7], min: null, max: null, pop: null };
        const short = dayForecast(slots, date);
        const noon = short.hours.find(hour => hour.hour === 12) ?? short.hours[0];
        const dateMs = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8)));
        const offset = (dateMs - midDate) / DAY;
        const periods = ["Am", "Pm", ""];
        const descriptions = [...new Set(periods.map(period => land[`wf${offset}${period}`]).filter(Boolean))];
        const midPop = range(periods.map(period => number(land[`rnSt${offset}${period}`]))).max;
        const min = (short.rangeType === "daily" ? short.min : number(temperature[`taMin${offset}`])) ?? short.min;
        const max = (short.rangeType === "daily" ? short.max : number(temperature[`taMax${offset}`])) ?? short.max;
        return { ...day, min, max, pop: short.pop ?? midPop, sky: noon?.sky, pty: noon?.pty,
            descriptions: noon ? [] : descriptions,
            source: noon ? (short.rangeType === "daily" ? "단기예보" : "단기예보 · 수신 범위") :
                (min !== null || max !== null || midPop !== null || descriptions.length ? "서울 권역 중기예보" : "예보 미수신") };
    });
    return { days, generatedAt: now.toISOString(), midIssue,
        warnings: [shortResult, temperatureResult, landResult]
            .flatMap((result, index) => result.status === "rejected"
                ? [`${["단기예보", "중기기온", "중기육상"][index]}: ${failureCode(result)}`] : []) };
}
export async function weather(location, key, origin, now = new Date()) {
    const today = dayKey(kst(now));
    const yesterday = dayKey(kst(new Date(now.getTime() - 24 * HOUR)));
    const tomorrow = dayKey(kst(new Date(now.getTime() + 24 * HOUR)));
    const base = issueTime(now, "short");
    // Yesterday's 23:00 bulletin covers the whole of today, including early-morning lows.
    const seedBase = { base_date: yesterday, base_time: "2300" };
    const ncstBase = issueTime(now, "now");
    const ultraBase = issueTime(now, "ultra");
    const history = async () => {
        const cache = globalThis.caches?.default;
        const cacheUrl = `${origin}/cache/aws-observations/${location.station}/${yesterday}`;
        const hit = await cache?.match(cacheUrl);
        const hours = hit ? await hit.json() : Array(24).fill(null);
        const requested = Array.from({ length: AWS_HOURS }, (_, index) => AWS_START + index);
        const deadline = Date.now() + 12000;
        let changed = false;
        for (let attempt = 0; attempt < 2; attempt++) {
            const missing = requested.filter(hour => !hours[hour]);
            if (!missing.length) break;
            let index = 0;
            // Leave room for the four simultaneous forecast requests.
            await Promise.all(Array.from({ length: 2 }, async () => {
                while (index < missing.length && Date.now() < deadline) {
                    const hour = missing[index++];
                    const timestamp = yesterday + String(hour).padStart(2, "0") + "00";
                    try {
                        const response = await upstream("typ01/url/awsh.php", {
                            var: "TA", tm: timestamp, stn: location.station, help: 1
                        }, key, 3000);
                        hours[hour] = parseAws(await response.text(), location.station, timestamp);
                        changed = true;
                    } catch { /* Missing observations remain null. */ }
                }
            }));
        }
        if (cache && changed) {
            const latest = await cache.match(cacheUrl);
            if (latest) {
                const prior = await latest.json();
                for (const hour of requested) hours[hour] ??= prior[hour];
            }
            await cache.put(cacheUrl, Response.json(hours, { headers: { "Cache-Control": "public, max-age=86400" } }));
        }
        return hours;
    };
    const results = await Promise.allSettled([
        history(), forecast("getUltraSrtNcst", ncstBase, location, key, origin),
        forecast("getVilageFcst", seedBase, location, key, origin, 3600),
        forecast("getVilageFcst", base, location, key, origin),
        forecast("getUltraSrtFcst", ultraBase, location, key, origin)
    ]);
    const value = (i, fallback) => results[i].status === "fulfilled" ? results[i].value : fallback;
    const historyHours = value(0, Array(24).fill(null));
    const observations = Object.fromEntries(value(1, []).map(i => [i.category, number(i.obsrValue)]));
    const merged = new Map();
    for (const item of [...value(2, []), ...value(3, [])]) merged.set(item.fcstDate + item.fcstTime + item.category, item);
    // Ultra-short forecasts refine the next six hours; daily extrema stay in the short forecast.
    const slots = groupForecast([...merged.values()]);
    const ultraSlots = groupForecast(value(4, []));
    for (const slot of slots) {
        const ultra = ultraSlots.find(s => s.date === slot.date && s.hour === slot.hour);
        if (ultra) for (const category of ["SKY", "PTY", "REH", "WSD"]) if (ultra[category] !== undefined) slot[category] = ultra[category];
        if (ultra?.T1H !== undefined) slot.TMP = ultra.T1H;
    }
    const count = historyHours.filter(h => h?.temp !== null && h?.temp !== undefined).length;
    const warnings = [];
    if (location.station && count < AWS_HOURS) warnings.push(`어제 정시 관측 ${count}/${AWS_HOURS}개 수신`);
    ["현재 실황", "오늘 이른 시간 예보", "최신 단기예보", "초단기예보"].forEach((name, index) => {
        const result = results[index + 1];
        if (result.status === "rejected") warnings.push(`${name} 수신 실패 (${failureCode(result)})`);
    });
    return { location, generatedAt: now.toISOString(), todayKey: today, warnings,
        current: { temp: observations.T1H ?? null, humidity: observations.REH ?? null,
            wind: observations.WSD ?? null, rain: observations.RN1 ?? null, pty: observations.PTY ?? null,
            date: ncstBase.base_date, time: ncstBase.base_time },
        yesterday: { date: yesterday, ...range(historyHours.map(h => h?.temp ?? null)), count, expected: location.station ? AWS_HOURS : 0,
            hours: historyHours.map((h, hour) => ({ hour, temp: h?.temp ?? null })) },
        today: dayForecast(slots, today), tomorrow: dayForecast(slots, tomorrow),
        forecastIssue: base, ultraIssue: ultraBase };
}
export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname !== "/weather" && url.pathname !== "/api/weather") return new Response(null, { status: 404 });
        const headers = { "Access-Control-Allow-Origin": env.SITE_ORIGIN, Vary: "Origin", "Cache-Control": "no-store" };
        if (request.headers.get("Origin") !== env.SITE_ORIGIN) return new Response(null, { status: 403 });
        if (request.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
        const id = url.searchParams.get("location") ?? "seocho";
        if (id !== "seocho") return Response.json({ error: "invalid_location" }, { status: 400, headers });
        if (!env.KMA_AUTH_KEY) return Response.json({ error: "not_configured" }, { status: 503, headers });
        try {
            const now = new Date();
            const today = dayKey(kst(now));
            const weekly = url.searchParams.get("view") === "week";
            const cacheKey = weekly ? `${id}/week/${midIssueTime(now)}` : id;
            const data = await cached(`${url.origin}/cache/summary/v4/${today}/${cacheKey}`, 300, async () => {
                const result = weekly ? await weekWeather(env.KMA_AUTH_KEY, url.origin, now)
                    : await weather(seocho, env.KMA_AUTH_KEY, url.origin, now);
                const usable = weekly ? result.days.some(day => day.min !== null || day.max !== null || day.pop !== null || day.descriptions?.length)
                    : result.current.temp !== null || result.yesterday.count || result.today.hours.length || result.tomorrow.hours.length;
                if (!usable) throw new WeatherUnavailable(result.warnings);
                return result;
            });
            return Response.json(data, { headers });
        } catch (error) {
            const warnings = error instanceof WeatherUnavailable ? error.warnings : undefined;
            return Response.json({ error: "upstream_unavailable", warnings }, { status: 502, headers });
        }
    }
};
