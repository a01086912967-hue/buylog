// 로블록스 그룹 가입일 확인 (그룹 지급은 그룹에 가입하고 14일이 지나야 받을 수 있어요)
// - 닉네임으로 유저를 찾고, 로블록스 공식 Open Cloud API로 그룹 가입 시각을 가져와요.
// - 로블록스 비밀번호나 쿠키는 필요 없어요. 그룹용 API 키만 있으면 돼요.
//
// 환경변수 (Railway > Variables)
//   ROBLOX_GROUP_ID : 그룹 번호 (그룹 주소 roblox.com/communities/1234567/... 의 숫자)
//   ROBLOX_API_KEY  : create.roblox.com 에서 만든 Open Cloud API 키 (groups 읽기 권한)
// API 키가 없으면 "가입했는지"까지만 확인돼요 (가입일은 안 나와요).

const WAIT_DAYS = 14;
const DAY = 24 * 60 * 60 * 1000;
const cache = new Map(); // name(lower) -> { exp, data }
let groupInfo = { ts: 0, data: null };

const t8 = () => AbortSignal.timeout(8000);
async function getJson(url, opts = {}) {
    const r = await fetch(url, { ...opts, signal: t8() });
    const text = await r.text();
    let j = null;
    try {
        j = JSON.parse(text);
    } catch (e) {}
    return { ok: r.ok, status: r.status, json: j, text };
}

async function findUser(name) {
    const r = await getJson('https://users.roblox.com/v1/usernames/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usernames: [name], excludeBannedUsers: true }),
    });
    if (!r.ok) throw new Error('로블록스 서버가 응답하지 않아요. 잠시 후 다시 해 주세요.');
    const u = r.json && r.json.data && r.json.data[0];
    return u ? { id: u.id, name: u.name, displayName: u.displayName || u.name } : null;
}

async function headshot(userId) {
    try {
        const r = await getJson(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=false`);
        const d = r.json && r.json.data && r.json.data[0];
        return d && d.state === 'Completed' ? d.imageUrl : null;
    } catch (e) {
        return null;
    }
}

async function getGroup() {
    const gid = process.env.ROBLOX_GROUP_ID;
    if (!gid) return null;
    if (groupInfo.data && Date.now() - groupInfo.ts < 60 * 60 * 1000) return groupInfo.data;
    try {
        const r = await getJson(`https://groups.roblox.com/v1/groups/${gid}`);
        groupInfo = { ts: Date.now(), data: { id: gid, name: (r.json && r.json.name) || '그룹', members: (r.json && r.json.memberCount) || null, url: `https://www.roblox.com/communities/${gid}` } };
    } catch (e) {
        groupInfo = { ts: Date.now() - 50 * 60 * 1000, data: { id: gid, name: '그룹', members: null, url: `https://www.roblox.com/communities/${gid}` } };
    }
    return groupInfo.data;
}

// 그룹 가입 시각 (Open Cloud). 반환: { inGroup, joinedAt } / API 키 없으면 null
async function membershipTime(gid, userId) {
    const key = process.env.ROBLOX_API_KEY;
    if (!key) return null;
    const base = `https://apis.roblox.com/cloud/v2/groups/${gid}/memberships`;
    const headers = { 'x-api-key': key };
    // 1) 유저로 바로 찾기
    const f = await getJson(`${base}?maxPageSize=10&filter=${encodeURIComponent(`user == 'users/${userId}'`)}`, { headers });
    if (f.ok && f.json) {
        const m = (f.json.groupMemberships || []).find((x) => String(x.user || '').endsWith(`/${userId}`));
        return { inGroup: !!m, joinedAt: m && m.createTime ? Date.parse(m.createTime) : null };
    }
    if (f.status === 401 || f.status === 403) {
        console.error('[그룹 확인] API 키 권한 오류:', f.status, (f.text || '').slice(0, 200));
        throw new Error('그룹 확인 설정에 문제가 있어요. 운영진에게 알려 주세요.');
    }
    // 2) 필터가 안 되면 목록을 넘겨 가며 찾기 (최대 5,000명)
    let token = '';
    for (let i = 0; i < 50; i++) {
        const r = await getJson(`${base}?maxPageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, { headers });
        if (!r.ok || !r.json) break;
        const m = (r.json.groupMemberships || []).find((x) => String(x.user || '').endsWith(`/${userId}`));
        if (m) return { inGroup: true, joinedAt: m.createTime ? Date.parse(m.createTime) : null };
        token = r.json.nextPageToken;
        if (!token) return { inGroup: false, joinedAt: null };
    }
    return null;
}

// API 키가 없을 때: 가입 여부만 (공개 API)
async function inGroupPublic(gid, userId) {
    const r = await getJson(`https://groups.roblox.com/v2/users/${userId}/groups/roles`);
    if (!r.ok || !r.json) return null;
    return (r.json.data || []).some((g) => String(g.group && g.group.id) === String(gid));
}

async function check(rawName) {
    const name = String(rawName || '').trim().replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) return { status: 'bad', error: '로블록스 닉네임(영문·숫자·_ 3~20자)을 입력해 주세요.' };
    const k = name.toLowerCase();
    const c = cache.get(k);
    if (c && c.exp > Date.now()) return c.data;

    const group = await getGroup();
    if (!group) return { status: 'error', error: '아직 그룹 설정이 안 됐어요. 운영진에게 알려 주세요.' };
    const user = await findUser(name);
    if (!user) return { status: 'notfound', error: '그런 닉네임의 로블록스 유저가 없어요. 닉네임(디스플레이 이름 말고 @아이디)을 확인해 주세요.' };
    user.avatar = await headshot(user.id);

    let inGroup = null;
    let joinedAt = null;
    const m = await membershipTime(group.id, user.id);
    if (m) {
        inGroup = m.inGroup;
        joinedAt = m.joinedAt;
    } else {
        inGroup = await inGroupPublic(group.id, user.id);
    }
    const out = { status: 'ok', group, user, inGroup, joinedAt, waitDays: WAIT_DAYS };
    if (joinedAt) {
        out.eligibleAt = joinedAt + WAIT_DAYS * DAY;
        out.eligible = Date.now() >= out.eligibleAt;
        out.days = Math.floor((Date.now() - joinedAt) / DAY);
    }
    cache.set(k, { exp: Date.now() + 60 * 1000, data: out });
    if (cache.size > 500) cache.delete(cache.keys().next().value);
    return out;
}

module.exports = { check, getGroup, WAIT_DAYS };
