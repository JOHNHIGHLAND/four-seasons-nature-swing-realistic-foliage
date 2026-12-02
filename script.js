const glCanvas = document.getElementById("glCanvas");
const hudCanvas = document.getElementById("hudCanvas");
const hudCtx = hudCanvas.getContext("2d");

const gl = glCanvas.getContext("webgl2", {
  antialias: false,
  powerPreference: "high-performance",
}) || glCanvas.getContext("webgl", {
  antialias: false,
  powerPreference: "high-performance",
});

const VERTEX_SHADER = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// v21 — Realistic Botanical Foliage & Smooth 60 FPS:
// 1. Lá cây chân thật hơn rõ rệt (Realistic Botanical Leaf Clusters & Individual Leaf Silhouettes):
//    - Thay vì khối mây trơn mịn, vòm tán nay được cấu tạo từ hàng ngàn chiếc lá thật đan xếp lớp (High-Frequency Overlapping Leaf Sprays):
//      + Pháp tuyến tán lá chi tiết theo từng cụm lá nhỏ (Analytic Canopy Normal) giúp bắt ánh nắng viền (Specular Leaf Sheen),
//        tạo độ sâu hốc tối giữa các tầng lá (Deep Crown Self-Occlusion) và ánh sáng xuyên qua phiến lá mỏng (Subsurface Translucency).
//      + Rìa tán lá lộ rõ từng nhúm lá răng cưa tự nhiên và các cành nhỏ đan xen lấp ló bên trong vòm lá.
//    - Từng chiếc lá rơi trong không trung có hình dáng chiếc lá thực thụ (nhọn đầu, phình giữa, có gân sống lá chính giữa và đổ bóng sáng/tối 2 mặt lá khi xoay lật theo gió).
//    - Lá rụng đọng trên thảm cỏ cũng có hình dáng chiếc lá nằm đan xen nhiều góc độ chứ không còn là chấm vuông đơn điệu.
// 2. Duy trì tốc độ siêu mượt 60 FPS với AABB Fast-Skip và adaptive resolution.
const FRAGMENT_SHADER = `
precision highp float;

varying vec2 v_uv;

uniform vec2 u_res;
uniform float u_time;
uniform float u_toAutumn;
uniform float u_toWinter;
uniform float u_leafCov;
uniform float u_snowCov;
uniform float u_blossom;
uniform float u_swingRad;
uniform float u_fallIntensity;
uniform float u_windGust;

// ============================================================================
// 1. NHIỄU ĐA TẦN & CẤU TRÚC LÁ THỰC VẬT
// ============================================================================
float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float hash31(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
    mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y),
    u.z
  );
}

float fbm2(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = m * p * 2.02 + vec2(1.3, 7.1);
    a *= 0.5;
  }
  return v;
}

// Hàm tạo hình dáng chiếc lá thực vật 2D chuẩn xác (nhọn đầu, phình thân, thuôn cuống)
// Trả về giá trị < 1.0 nếu nằm bên trong phiến lá, đồng thời xuất ra gân sống lá (veinOut)
float leafSilhouette(vec2 p, out float veinOut, out float bladeSideOut) {
  // Chuẩn hóa chiều dài lá x in [-1, 1], chiều rộng y
  float x = p.x;
  // Độ phình của phiến lá: bầu ở phần cuống-giữa và thuôn nhọn dần về chóp lá (x -> +1)
  float profile = sqrt(max(0.0, 1.0 - x * x)) * (1.0 - 0.32 * x);
  float normY = p.y / max(0.05, profile);
  float dist = max(abs(x), abs(normY));
  veinOut = 1.0 - smoothstep(0.0, 0.16, abs(normY));
  bladeSideOut = sign(p.y);
  return dist;
}

float barkHeight(vec3 p) {
  vec3 q = vec3(p.x * 9.5, p.y * 1.9, p.z * 9.5);
  float warp = noise3(q * 0.7) * 1.35;
  float ridge1 = 1.0 - abs(noise3(q + vec3(warp, 0.0, warp)) * 2.0 - 1.0);
  float ridge2 = 1.0 - abs(noise3(q * 2.3 + vec3(0.0, warp, 0.0)) * 2.0 - 1.0);
  return ridge1 * ridge1 * 0.68 + ridge2 * ridge2 * 0.32;
}

float oakWoodGrain(vec3 p) {
  float flow = noise3(vec3(p.x * 4.2, p.y * 11.0, p.z * 7.5)) * 2.0;
  float ringDist = length(vec2(p.y * 15.0, p.z * 6.0)) + p.x * 1.8 + flow;
  float rings = fract(ringDist * 4.5);
  float ringLine = smoothstep(0.0, 0.18, rings) * (1.0 - smoothstep(0.78, 1.0, rings));
  float fineFibers = noise3(vec3(p.x * 60.0, p.y * 200.0, p.z * 150.0));
  return mix(ringLine, fineFibers, 0.35);
}

// ============================================================================
// 2. HÌNH KHỐI 3D (SDF): CÂY CỔ THỤ LỚN BỀ THẾ, CÀNH VƯƠN RỘNG & XÍCH ĐU
// ============================================================================
float sdCapsule(vec3 p, vec3 a, vec3 b, float r0, float r1) {
  vec3 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  float r = mix(r0, r1, h);
  return length(pa - ba * h) - r;
}

float sdRoundBox(vec3 p, vec3 b, float r) {
  vec3 q = abs(p) - b;
  return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r;
}

float sdTorus(vec3 p, vec2 t) {
  vec2 q = vec2(length(p.xz) - t.x, p.y);
  return length(q) - t.y;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

void getSwingPose(out vec3 pivot, out vec3 seatCenter, out float swingZ, out float swingX) {
  pivot = vec3(0.24, 1.34, 2.78);
  float ropeLen = 1.82;
  float gustBoost = 1.0 + u_windGust * 0.45;
  swingZ = sin(u_swingRad) * 2.5 * gustBoost;
  swingX = sin(u_swingRad) * 0.42 * gustBoost - u_windGust * 0.04;
  seatCenter = pivot + vec3(
    sin(swingX) * ropeLen,
    -cos(swingX) * cos(swingZ) * ropeLen,
    sin(swingZ) * ropeLen * 0.42
  );
}

vec2 mapSolidScene(vec3 p) {
  if (p.x < -2.9 || p.x > 3.9 || p.y < -1.15 || p.y > 3.15 || p.z < 1.8 || p.z > 4.4) {
    return vec2(0.55, 1.0);
  }

  vec3 trunkBase = vec3(2.38, -1.05, 3.12);
  float hRel = p.y - trunkBase.y;

  float curveX = -pow(max(0.0, hRel), 1.30) * 0.17 + sin(hRel * 1.1) * 0.045;
  float curveZ = sin(hRel * 0.85) * 0.055;
  vec2 trunkAxis = trunkBase.xz + vec2(curveX, curveZ);

  vec2 relXZ = p.xz - trunkAxis;
  float ang = atan(relXZ.y, relXZ.x);
  float buttress = pow(cos(ang * 3.0 + 0.4) * 0.5 + 0.5, 1.5);
  float rootFlare = pow(max(0.0, 1.05 - hRel) / 1.05, 2.2) * (0.34 + 0.58 * buttress);
  float topTaper = smoothstep(2.75, 1.25, p.y);
  float trunkR = (0.56 + rootFlare - hRel * 0.048) * topTaper;

  float bDisp = barkHeight(p) * 0.052 * topTaper;
  float dTrunk = length(relXZ) - (trunkR + bDisp);
  dTrunk = max(dTrunk, -p.y - 1.12);

  float dB1 = sdCapsule(p, vec3(2.02, 0.88, 3.05), vec3(1.06, 1.22, 2.88), 0.21, 0.145);
  dB1 = smin(dB1, sdCapsule(p, vec3(1.06, 1.22, 2.88), vec3(0.08, 1.36, 2.78), 0.145, 0.105), 0.07);
  dB1 = smin(dB1, sdCapsule(p, vec3(0.08, 1.36, 2.78), vec3(-1.12, 1.52, 2.68), 0.105, 0.058), 0.06);
  dB1 = smin(dB1, sdCapsule(p, vec3(-1.12, 1.52, 2.68), vec3(-2.35, 1.68, 2.58), 0.058, 0.012), 0.04);

  float dB2 = sdCapsule(p, vec3(2.05, 1.32, 3.08), vec3(1.22, 1.92, 3.22), 0.175, 0.112);
  dB2 = smin(dB2, sdCapsule(p, vec3(1.22, 1.92, 3.22), vec3(0.22, 2.34, 3.32), 0.112, 0.058), 0.06);
  dB2 = smin(dB2, sdCapsule(p, vec3(0.22, 2.34, 3.32), vec3(-0.95, 2.62, 3.42), 0.058, 0.012), 0.04);

  float dB3 = sdCapsule(p, vec3(2.00, 1.45, 3.10), vec3(1.72, 2.22, 3.18), 0.145, 0.055);
  dB3 = smin(dB3, sdCapsule(p, vec3(1.72, 2.22, 3.18), vec3(1.36, 2.72, 3.22), 0.055, 0.012), 0.04);
  dB3 = smin(dB3, sdCapsule(p, vec3(1.96, 1.58, 3.12), vec3(2.72, 2.22, 3.24), 0.118, 0.014), 0.05);

  float dSub = 100.0;
  dSub = min(dSub, sdCapsule(p, vec3(1.48, 1.08, 2.95), vec3(0.88, 0.76, 2.52), 0.078, 0.014));
  dSub = min(dSub, sdCapsule(p, vec3(0.85, 1.26, 2.85), vec3(0.24, 1.84, 2.48), 0.080, 0.014));
  dSub = min(dSub, sdCapsule(p, vec3(-0.02, 1.38, 2.76), vec3(-0.68, 0.92, 2.45), 0.065, 0.012));
  dSub = min(dSub, sdCapsule(p, vec3(-0.55, 1.45, 2.72), vec3(-1.32, 2.04, 2.48), 0.062, 0.012));
  dSub = min(dSub, sdCapsule(p, vec3(-1.22, 1.54, 2.66), vec3(-1.98, 1.18, 2.38), 0.050, 0.010));
  dSub = min(dSub, sdCapsule(p, vec3(1.52, 1.68, 3.16), vec3(0.92, 2.24, 2.84), 0.064, 0.012));
  dSub = min(dSub, sdCapsule(p, vec3(1.88, 1.12, 3.00), vec3(1.46, 0.70, 2.62), 0.056, 0.012));

  float dBranches = smin(smin(smin(dB1, dB2, 0.09), dB3, 0.09), dSub, 0.05) + bDisp * 0.35;
  float dWood = smin(dTrunk, dBranches, 0.16);

  vec3 pivot, seatCenter;
  float swingZ, swingX;
  getSwingPose(pivot, seatCenter, swingZ, swingX);

  float seatHalfW = 0.43;
  vec3 lTop = pivot + vec3(-seatHalfW * 0.92, 0.0, 0.0);
  vec3 rTop = pivot + vec3( seatHalfW * 0.92, 0.0, 0.0);
  vec3 lBot = seatCenter + vec3(-seatHalfW * 0.94, 0.014, 0.0);
  vec3 rBot = seatCenter + vec3( seatHalfW * 0.94, 0.014, 0.0);

  vec3 pKnotL = p - lTop;
  vec3 pKnotR = p - rTop;
  float dCoilL = length(vec2(length(pKnotL.yz) - 0.112, pKnotL.x)) - 0.019;
  float dCoilR = length(vec2(length(pKnotR.yz) - 0.106, pKnotR.x)) - 0.019;

  float twistAng = p.y * 85.0;
  vec2 twistOff = vec2(cos(twistAng), sin(twistAng)) * 0.0032;
  float dRopeL = sdCapsule(p + vec3(twistOff.x, 0.0, twistOff.y), lTop - vec3(0.0, 0.09, 0.0), lBot, 0.015, 0.015);
  float dRopeR = sdCapsule(p - vec3(twistOff.x, 0.0, twistOff.y), rTop - vec3(0.0, 0.09, 0.0), rBot, 0.015, 0.015);
  float dRopes = min(min(dRopeL, dRopeR), min(dCoilL, dCoilR));

  vec3 pRingL = p - (lBot + vec3(0.0, 0.020, 0.0));
  vec3 pRingR = p - (rBot + vec3(0.0, 0.020, 0.0));
  float dMetal = min(sdTorus(pRingL.xzy, vec2(0.023, 0.006)), sdTorus(pRingR.xzy, vec2(0.023, 0.006)));

  vec3 pSeat = p - seatCenter;
  float cz = cos(swingZ * 0.35), sz = sin(swingZ * 0.35);
  pSeat.yz = mat2(cz, -sz, sz, cz) * pSeat.yz;
  float dSeat = sdRoundBox(pSeat, vec3(seatHalfW * 1.12, 0.028, 0.132), 0.008);

  float dMin = dWood;
  float matId = 1.0;
  if (dRopes < dMin) { dMin = dRopes; matId = 2.0; }
  if (dSeat  < dMin) { dMin = dSeat;  matId = 3.0; }
  if (dMetal < dMin) { dMin = dMetal; matId = 4.0; }

  return vec2(dMin, matId);
}

vec3 calcSolidNormal(vec3 p) {
  vec2 e = vec2(0.0035, 0.0);
  return normalize(vec3(
    mapSolidScene(p + e.xyy).x - mapSolidScene(p - e.xyy).x,
    mapSolidScene(p + e.yxy).x - mapSolidScene(p - e.yxy).x,
    mapSolidScene(p + e.yyx).x - mapSolidScene(p - e.yyx).x
  ));
}

// ============================================================================
// 3. TÁN LÁ CHÂN THẬT: TỪNG NHÚM LÁ XẾP LỚP, GÂN LÁ & PHÁP TUYẾN BẮT SÁNG
// ============================================================================
// Hàm mật độ lá chi tiết đa tầng (Macro Boughs + Mid Sprays + Micro Individual Leaves)
float evalLeafField(vec3 q, float leafCov, out float leafToneOut, out float microLeafOut, out float crownDepthOut) {
  float e1  = length((q - vec3(-1.82, 1.72, 2.58)) / vec3(1.42, 0.84, 1.16));
  float e2  = length((q - vec3(-0.48, 1.88, 2.72)) / vec3(1.62, 0.96, 1.28));
  float e3  = length((q - vec3(0.86,  2.12, 3.02)) / vec3(1.68, 1.04, 1.36));
  float e4  = length((q - vec3(2.05,  2.22, 3.18)) / vec3(1.52, 1.08, 1.30));
  float e5  = length((q - vec3(2.62,  1.46, 3.02)) / vec3(1.08, 0.88, 1.08));
  float e6  = length((q - vec3(0.18,  1.32, 2.52)) / vec3(0.95, 0.58, 0.80));
  float e7  = length((q - vec3(1.34,  1.06, 2.62)) / vec3(0.92, 0.58, 0.80));
  float e8  = length((q - vec3(-1.08, 1.42, 2.56)) / vec3(1.04, 0.64, 0.84));
  float e9  = length((q - vec3(0.42,  2.58, 3.15)) / vec3(1.36, 0.76, 1.10));
  float e10 = length((q - vec3(-2.12, 1.38, 2.48)) / vec3(0.88, 0.56, 0.76));

  float gA = smin(smin(e1, e2, 0.28), smin(e3, e4, 0.28), 0.28);
  float gB = smin(smin(e5, e6, 0.26), smin(e7, e8, 0.26), 0.26);
  float gC = smin(e9, e10, 0.26);
  float minDist = smin(smin(gA, gB, 0.27), gC, 0.27);

  // Độ sâu từ lõi tán ra ngoài rìa tán (0 = lõi tối bên trong, 1 = rìa lá ngoài cùng đón nắng)
  crownDepthOut = clamp(minDist, 0.0, 1.35);

  // Nhiễu phân cành cấp 1, nhúm lá cấp 2 và phiến lá nhỏ cấp 3 tạo rìa tán răng cưa tự nhiên
  float bough1 = noise3(q * 2.9);
  float spray2 = noise3(q * 7.8 + vec3(2.4, 1.3, 3.7));
  // Họa tiết phiến lá chi tiết cao tần (Crisp Leaf Blades)
  float bladeWave = 1.0 - abs(noise3(q * 19.5) * 2.0 - 1.0);
  float microLeaf = noise3(q * 31.0) * 0.55 + bladeWave * 0.45;
  microLeafOut = microLeaf;

  float edgeSerration = (bough1 - 0.5) * 0.34 + (spray2 - 0.5) * 0.24 + (microLeaf - 0.5) * 0.16;
  minDist += edgeSerration;

  if (minDist > 1.38) {
    leafToneOut = 0.5;
    return 0.0;
  }

  leafToneOut = clamp(bough1 * 0.42 + spray2 * 0.34 + microLeaf * 0.24, 0.0, 1.0);

  // Khe hở ánh sáng tự nhiên giữa các chùm lá (khe nhỏ thật như tán cây ngoài đời)
  float leafGaps = smoothstep(0.64, 0.84, noise3(q * 6.5 + vec3(4.1, 1.9, 2.7))) * 0.32;

  float macroCanopy = 1.0 - smoothstep(0.22, 1.32, minDist);
  float density = macroCanopy * (0.68 + bough1 * 0.36 + spray2 * 0.34 + microLeaf * 0.32) - leafGaps;

  // Ngưỡng sắc nét (sharp step) giúp từng cụm lá có viền rõ ràng thay vì mờ như sương mù
  float thresh = 0.88 - leafCov * 0.78;
  return smoothstep(thresh - 0.08, thresh + 0.08, density);
}

float sampleCanopyDetailed(vec3 p, float time, float leafCov, out float leafToneOut, out vec3 leafNormalOut, out float crownDepthOut) {
  leafToneOut = 0.5;
  leafNormalOut = vec3(0.0, 1.0, 0.0);
  crownDepthOut = 0.5;
  if (p.y < 0.25 || p.y > 3.55 || p.x < -3.6 || p.x > 3.9 || leafCov <= 0.005) return 0.0;

  float flex = clamp((2.4 - p.x) * 0.30, 0.0, 1.0);
  float gustWave = (1.0 + u_windGust * 1.85);
  // Gió rung rinh từng cụm lá nhỏ (flutter) kết hợp uốn cong cả cành
  vec3 wind = vec3(
    (sin(time * (1.5 + u_windGust * 1.4) + p.y * 2.2 + p.z * 1.5) + u_windGust * 1.4) * gustWave + sin(time * 5.2 + p.x * 12.0) * 0.012,
    cos(time * 1.25 + p.x * 1.8) * 0.28 + cos(time * 4.8 + p.z * 11.0) * 0.010,
    sin(time * 1.15 + p.x * 1.6)
  ) * 0.044 * flex;
  vec3 q = p + wind;

  float microLeaf;
  float dCenter = evalLeafField(q, leafCov, leafToneOut, microLeaf, crownDepthOut);
  if (dCenter <= 0.005) return 0.0;

  // Tính vector pháp tuyến 3D của từng cụm lá nhỏ bằng 3 mẫu lân cận (Tetrahedral Gradient)
  // giúp ánh nắng hắt lên mặt trên phiến lá và đổ bóng mặt dưới chân thật như mô hình 3D
  float dTone, dMicro, dDepth;
  float eps = 0.045;
  float dx = evalLeafField(q + vec3(eps, 0.0, 0.0), leafCov, dTone, dMicro, dDepth) - dCenter;
  float dy = evalLeafField(q + vec3(0.0, eps, 0.0), leafCov, dTone, dMicro, dDepth) - dCenter;
  float dz = evalLeafField(q + vec3(0.0, 0.0, eps), leafCov, dTone, dMicro, dDepth) - dCenter;

  // Pha trộn pháp tuyến vòm tán với góc nghiêng ngẫu nhiên của từng phiến lá nhỏ
  vec3 leafTilt = vec3(
    sin(microLeaf * 18.0 + q.x * 14.0),
    0.65 + 0.35 * cos(microLeaf * 15.0 + q.y * 12.0),
    cos(microLeaf * 16.0 + q.z * 14.0) - 0.3
  );
  vec3 gradN = vec3(-dx, -dy, -dz);
  if (length(gradN) > 1e-4) {
    leafNormalOut = normalize(normalize(gradN) * 0.65 + normalize(leafTilt) * 0.35);
  } else {
    leafNormalOut = normalize(leafTilt);
  }

  return dCenter;
}

float sampleCanopyShadow(vec3 p, float time, float leafCov) {
  float t1, t2;
  vec3 n1;
  return sampleCanopyDetailed(p, time, leafCov, t1, n1, t2);
}

// ============================================================================
// 4. BẦU TRỜI, MÂY KHỐI & DÃY NÚI RỪNG
// ============================================================================
vec3 renderSkyAndMountains(vec3 ro, vec3 rd, vec3 sunDir) {
  float sunCos = max(dot(rd, sunDir), 0.0);

  vec3 skyZenithSum = vec3(0.16, 0.46, 0.85);
  vec3 skyHorizSum  = vec3(0.80, 0.92, 0.98);

  vec3 skyZenithAut = vec3(0.66, 0.26, 0.13);
  vec3 skyHorizAut  = vec3(1.00, 0.76, 0.44);

  vec3 skyZenithWin = vec3(0.40, 0.60, 0.84);
  vec3 skyHorizWin  = vec3(0.88, 0.94, 0.99);

  vec3 zenith = mix(mix(skyZenithSum, skyZenithAut, u_toAutumn), skyZenithWin, u_toWinter);
  vec3 horiz  = mix(mix(skyHorizSum,  skyHorizAut,  u_toAutumn), skyHorizWin,  u_toWinter);

  float upT = pow(clamp(rd.y * 2.2, 0.0, 1.0), 0.65);
  vec3 sky = mix(horiz, zenith, upT);

  vec3 sunColor = mix(vec3(1.38, 1.24, 0.95), vec3(1.48, 0.94, 0.50), u_toAutumn);
  sky += sunColor * (pow(sunCos, 8.0) * 0.34 + pow(sunCos, 64.0) * 0.85);
  sky += sunColor * smoothstep(0.9991, 0.9997, sunCos) * 4.5;

  if (rd.y > 0.02) {
    vec2 cloudPlane = rd.xz / (rd.y + 0.18) * 1.4 - vec2(u_time * (0.015 + u_windGust * 0.012), u_time * 0.005);
    float c1 = fbm2(cloudPlane);
    float c2 = noise2(cloudPlane * 2.6 + vec2(3.4, 1.2));
    float cloudMask = smoothstep(0.48, 0.80, c1 * 0.74 + c2 * 0.26) * smoothstep(0.02, 0.18, rd.y);

    if (cloudMask > 0.001) {
      float cSun = noise2(cloudPlane + sunDir.xz * 0.25);
      float cloudLit = clamp(0.55 + (c1 - cSun) * 3.0, 0.2, 1.3);
      vec3 cDark = mix(vec3(0.62, 0.72, 0.84), vec3(0.72, 0.48, 0.42), u_toAutumn);
      vec3 cBright = mix(vec3(1.18, 1.15, 1.08), vec3(1.25, 0.96, 0.70), u_toAutumn);
      vec3 cloudCol = mix(cDark, cBright, clamp(cloudLit, 0.0, 1.0)) + sunColor * pow(sunCos, 6.0) * 0.45;
      sky = mix(sky, cloudCol, cloudMask * 0.86);
    }
  }

  if (u_snowCov < 0.4 && rd.y > 0.14 && rd.y < 0.34 && rd.x < 0.2) {
    float flockX = -0.85 + mod(u_time * 0.045, 1.35);
    float flockY = 0.23 + sin(u_time * 0.7) * 0.015;
    for (int i = 0; i < 5; i++) {
      float fi = float(i);
      vec2 bPos = vec2(flockX - fi * 0.032, flockY + sin(fi * 2.1) * 0.016);
      vec2 dp = (rd.xy - bPos) / (0.012 - fi * 0.0008);
      if (abs(dp.x) < 1.0) {
        float flap = sin(u_time * 8.5 + fi * 1.3) * 0.45;
        float wingCurve = -abs(dp.x) * (0.42 + flap) + dp.x * dp.x * 0.35;
        float birdMask = 1.0 - smoothstep(0.06, 0.16, abs(dp.y - wingCurve));
        sky = mix(sky, vec3(0.12, 0.16, 0.22), birdMask * 0.85);
      }
    }
  }

  float mountainH = 0.135 + fbm2(vec2(rd.x * 3.2 + 0.5, 0.4)) * 0.085 + sin(rd.x * 2.4 + 0.4) * 0.02;
  if (rd.y < mountainH) {
    float mTex = noise2(vec2(rd.x * 18.0, rd.y * 35.0));
    vec3 mCol = mix(vec3(0.45, 0.64, 0.78), vec3(0.68, 0.52, 0.50), u_toAutumn);
    mCol = mix(mCol, vec3(0.72, 0.82, 0.94), u_toWinter);
    mCol *= 0.88 + mTex * 0.24;
    sky = mix(sky, mCol, smoothstep(mountainH, mountainH - 0.004, rd.y) * 0.75);
  }

  float hillH = 0.092 + fbm2(vec2(rd.x * 6.5 + 2.1, 1.3)) * 0.055;
  if (rd.y < hillH) {
    float hTex = noise2(vec2(rd.x * 32.0, rd.y * 45.0));
    vec3 hCol = mix(vec3(0.26, 0.48, 0.52), vec3(0.52, 0.36, 0.26), u_toAutumn);
    hCol = mix(hCol, vec3(0.54, 0.66, 0.82), u_toWinter);
    hCol *= 0.85 + hTex * 0.30;
    sky = mix(sky, hCol, smoothstep(hillH, hillH - 0.003, rd.y) * 0.88);
  }

  float treeVar = noise2(vec2(rd.x * 38.0, 2.0));
  float pineSpikes = (1.0 - abs(fract(rd.x * 52.0 + treeVar * 0.6) * 2.0 - 1.0)) * 0.014 * (0.3 + 0.7 * treeVar);
  float forestH = 0.046 + fbm2(vec2(rd.x * 12.0 + 4.0, 2.2)) * 0.036 + pineSpikes;
  if (rd.y < forestH) {
    float fTex = noise2(vec2(rd.x * 160.0, rd.y * 140.0)) * 0.5 + noise2(vec2(rd.x * 48.0, rd.y * 48.0)) * 0.5;
    vec3 fSum = vec3(0.08, 0.28, 0.18) * (0.70 + fTex * 0.60);
    vec3 fAut = vec3(0.30, 0.22, 0.13) * (0.70 + fTex * 0.60);
    vec3 fWin = vec3(0.36, 0.48, 0.64) * (0.78 + fTex * 0.48);
    vec3 fCol = mix(mix(fSum, fAut, u_toAutumn), fWin, u_toWinter);

    float mist = (1.0 - smoothstep(0.0, 0.032, rd.y)) * 0.36;
    fCol = mix(fCol, horiz, mist);

    sky = mix(sky, fCol, smoothstep(forestH, forestH - 0.003, rd.y) * 0.96);
  }

  return sky;
}

// ============================================================================
// 5. FAST BRANCHLESS BAYER 4x4 DITHERING & ACES TONE MAPPING
// ============================================================================
float bayer4x4Fast(vec2 pos) {
  vec2 p = mod(floor(pos), 4.0);
  float b = mod(p.x, 2.0) * 2.0 + mod(p.y, 2.0);
  float a = floor(p.x * 0.5) * 2.0 + floor(p.y * 0.5);
  float val = mod(b * 4.0 + a, 16.0);
  return val * 0.0625 - 0.5;
}

vec3 acescg(vec3 x) {
  float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

bool intersectAABB(vec3 ro, vec3 rd, vec3 boxMin, vec3 boxMax, out float tNear, out float tFar) {
  vec3 invRd = 1.0 / (rd + vec3(1e-6));
  vec3 t0 = (boxMin - ro) * invRd;
  vec3 t1 = (boxMax - ro) * invRd;
  vec3 tsmaller = min(t0, t1);
  vec3 tbigger = max(t0, t1);
  tNear = max(max(tsmaller.x, tsmaller.y), tsmaller.z);
  tFar = min(min(tbigger.x, tbigger.y), tbigger.z);
  return tFar >= max(tNear, 0.0);
}

void main() {
  vec2 pixelCoord = floor(gl_FragCoord.xy);
  vec2 uv = ((pixelCoord + 0.5) / u_res) * 2.0 - 1.0;
  float aspect = u_res.x / max(u_res.y, 1.0);

  vec3 ro = vec3(0.12, 0.18, -1.25);
  vec3 rd = normalize(vec3(uv.x * aspect * 0.70, uv.y * 0.70 - 0.02, 1.0));

  vec3 sunDir = normalize(vec3(-0.62, 0.36, 0.69));
  vec3 sunCol = mix(vec3(1.38, 1.24, 0.96), vec3(1.48, 0.96, 0.52), u_toAutumn);

  // 1. Bầu trời, mây khối & dãy núi rừng xa
  vec3 col = renderSkyAndMountains(ro, rd, sunDir);

  // 2. Giao cắt địa hình: Mặt hồ & Thảm cỏ
  float groundY = -0.95;
  float shoreZ = 5.4;

  if (rd.y < -0.002) {
    float tGround = (groundY - ro.y) / rd.y;
    if (tGround > 0.0 && tGround < 160.0) {
      vec3 hitPos = ro + rd * tGround;
      float shoreCurve = shoreZ + (fbm2(vec2(hitPos.x * 0.45, 1.2)) - 0.5) * 0.75;

      // A. Mặt hồ
      if (hitPos.z >= shoreCurve) {
        float distFromShore = hitPos.z - shoreCurve;
        vec2 wp = hitPos.xz;

        float w1 = sin(wp.y * 4.2 + u_time * 2.3 + fbm2(wp * 0.6) * 4.5);
        float w2 = cos(wp.x * 5.8 - wp.y * 3.1 + u_time * 1.7);
        float w3 = sin((wp.x * 11.0 + wp.y * 8.5) - u_time * 3.0) * 0.35;
        float w4 = noise2(wp * 20.0 + vec2(u_time * 0.8, -u_time * 1.1)) * 0.25;
        float shoreRipple = sin(distFromShore * 18.0 - u_time * 3.2) * exp(-distFromShore * 1.6) * 0.45;

        vec3 waveN = normalize(vec3(
          (w2 * 0.032 + w3 * 0.025 + w4 * 0.02) * (1.0 - u_snowCov * 0.85),
          1.0,
          (w1 * 0.055 + shoreRipple * 0.06 + w4 * 0.02) * (1.0 - u_snowCov * 0.85)
        ));

        vec3 reflDir = reflect(rd, waveN);
        reflDir.y = abs(reflDir.y);
        vec3 skyRefl = renderSkyAndMountains(hitPos, reflDir, sunDir);

        float depthFade = 1.0 - exp(-distFromShore * 0.14);
        vec3 waterBodySum = mix(vec3(0.14, 0.56, 0.62), vec3(0.05, 0.28, 0.38), depthFade);
        vec3 waterBodyAut = mix(vec3(0.16, 0.46, 0.54), vec3(0.06, 0.24, 0.34), depthFade);
        vec3 waterBody = mix(waterBodySum, waterBodyAut, u_toAutumn);

        vec3 iceCol = mix(vec3(0.62, 0.76, 0.90), vec3(0.45, 0.60, 0.78), depthFade);
        waterBody = mix(waterBody, iceCol, u_snowCov);

        float cosTheta = clamp(dot(-rd, waveN), 0.0, 1.0);
        float fresnel = clamp(0.04 + 0.96 * pow(1.0 - cosTheta, 4.2), 0.06, 0.92);
        col = mix(waterBody, skyRefl, fresnel * (1.0 - u_snowCov * 0.68));

        vec3 halfVec = normalize(sunDir - rd);
        float spec = pow(max(dot(waveN, halfVec), 0.0), 220.0);
        float broadSpec = pow(max(dot(waveN, halfVec), 0.0), 28.0);
        col += sunCol * (spec * 3.8 + broadSpec * 0.38) * (1.0 - u_snowCov * 0.75);
      }
      // B. Thảm cỏ & Lá rụng hình dáng chiếc lá thực thụ nằm trên thảm cỏ
      else {
        float distToWater = shoreCurve - hitPos.z;
        vec2 gp = hitPos.xz;

        float grassPatch = fbm2(gp * 1.4);
        float grassClump = noise2(gp * 14.0) * 0.5 + noise2(gp * 38.0) * 0.5;
        vec2 bladeCoord = vec2(gp.x * 95.0 + sin(gp.y * 28.0) * 1.2, gp.y * 42.0);
        float bladeStrands = noise2(bladeCoord) * 0.65 + noise2(bladeCoord * 2.3) * 0.35;

        vec3 gSum = mix(vec3(0.16, 0.38, 0.08), vec3(0.44, 0.68, 0.16), grassPatch * 0.55 + grassClump * 0.45);
        gSum *= 0.76 + bladeStrands * 0.48;

        vec3 gAut = mix(vec3(0.46, 0.32, 0.09), vec3(0.78, 0.58, 0.16), grassPatch * 0.55 + grassClump * 0.45);
        gAut *= 0.76 + bladeStrands * 0.48;

        // Lá rụng đọng trên cỏ mang hình chiếc lá bầu dục xoay ngẫu nhiên
        vec2 leafGrid = gp * 14.0;
        vec2 leafCellId = floor(leafGrid);
        vec2 leafCellF = fract(leafGrid) - 0.5;
        float leafH = hash21(leafCellId);
        float ang = leafH * 6.283;
        float ca = cos(ang), sa = sin(ang);
        vec2 rotCell = vec2(ca * leafCellF.x - sa * leafCellF.y, sa * leafCellF.x + ca * leafCellF.y) * 2.4;
        float gVein, gSide;
        float gLeafShape = leafSilhouette(rotCell, gVein, gSide);

        float windDriftMask = 1.0 - smoothstep(-2.4, 3.2, gp.x);
        float probThresh = mix(0.32, 0.76 + u_windGust * 0.18, windDriftMask);
        float hasGroundLeaf = step(gLeafShape, 1.0) * step(1.0 - probThresh, leafH) * u_toAutumn * (1.0 - u_snowCov * 0.85);

        vec3 fallenCol = fract(leafH * 7.3) > 0.66 ? vec3(0.92, 0.30, 0.06)
                       : (fract(leafH * 7.3) > 0.33 ? vec3(0.98, 0.56, 0.10) : vec3(0.76, 0.20, 0.04));
        fallenCol *= (0.85 + gVein * 0.25);
        gAut = mix(gAut, fallenCol, hasGroundLeaf * 0.94);

        vec3 gWin = mix(vec3(0.80, 0.86, 0.95), vec3(0.96, 0.98, 1.00), grassPatch * 0.5 + bladeStrands * 0.5);
        if (u_snowCov > 0.15 && u_snowCov < 0.75 && hasGroundLeaf > 0.5) {
          gWin = mix(gWin, fallenCol * 0.9, (1.0 - u_snowCov) * 0.65);
        }

        vec3 grassCol = mix(mix(gSum, gAut, u_toAutumn), gWin, u_snowCov);

        if (distToWater < 0.45) {
          float shoreTex = noise2(gp * 8.5);
          float wetMask = (1.0 - smoothstep(0.04, 0.45, distToWater + (shoreTex - 0.5) * 0.14)) * 0.84;
          vec3 bankCol = u_snowCov > 0.5 ? vec3(0.70, 0.78, 0.88) : vec3(0.20, 0.26, 0.13) * (0.62 + shoreTex * 0.68);
          grassCol = mix(grassCol, bankCol, wetMask);
        }

        float tToCanopy = (1.75 - hitPos.y) / max(0.1, sunDir.y);
        vec3 canopySamplePos = hitPos + sunDir * tToCanopy;
        float canopyShadowDensity = sampleCanopyShadow(canopySamplePos, u_time, u_leafCov);

        float trunkShadow = 1.0 - smoothstep(0.42, 1.15, length(canopySamplePos.xz - vec2(2.25, 3.12)));

        vec3 pivot, seatCenter;
        float sz, sx;
        getSwingPose(pivot, seatCenter, sz, sx);
        float tToSeat = (seatCenter.y - hitPos.y) / max(0.1, sunDir.y);
        vec3 seatShadowPos = hitPos + sunDir * tToSeat;
        float seatShadow = (1.0 - smoothstep(0.14, 0.52, length((seatShadowPos.xz - seatCenter.xz) / vec2(0.48, 0.18)))) * 0.65;

        float rootAO = (1.0 - smoothstep(0.55, 1.55, length(gp - vec2(2.38, 3.12)))) * 0.55;

        float totalShadow = clamp(max(canopyShadowDensity * 0.84, trunkShadow * 0.86) + seatShadow + rootAO, 0.0, 0.88);
        totalShadow *= (1.0 - u_snowCov * 0.82);

        vec3 directLight = sunCol * 0.96;
        vec3 ambientSkyLight = mix(vec3(0.22, 0.36, 0.40), vec3(0.35, 0.42, 0.52), u_toWinter);
        grassCol = grassCol * (ambientSkyLight + directLight * (1.0 - totalShadow));

        float fCell = hash21(floor(gp * 24.0));
        float fThresh = 0.982 - u_blossom * 0.018;
        if (u_snowCov < 0.25 && distToWater > 0.45 && totalShadow < 0.35 && fCell > fThresh) {
          vec2 ff = fract(gp * 24.0) - 0.5;
          float fMask = 1.0 - smoothstep(0.14, 0.40, length(ff));
          vec3 fCol = fCell > 0.991 ? vec3(1.12, 0.74, 0.88) : vec3(1.16, 1.10, 0.64);
          grassCol = mix(grassCol, fCol, fMask * 0.90);
        }

        if (u_snowCov < 0.65 && distToWater < 0.36) {
          float reedClump = smoothstep(0.54, 0.82, noise2(vec2(gp.x * 2.2 + 1.7, 0.5)));
          float reedBlade = sin(gp.x * 85.0 + noise2(gp * 12.0) * 3.0);
          if (reedClump > 0.1 && reedBlade > 0.35) {
            vec3 reedCol = mix(vec3(0.22, 0.44, 0.13), vec3(0.74, 0.52, 0.18), u_toAutumn);
            grassCol = mix(grassCol, reedCol * (0.75 + reedClump * 0.45), reedClump * 0.78);
          }
        }

        col = grassCol;
      }

      float fogFactor = 1.0 - exp(-max(0.0, tGround - 8.0) * 0.014);
      vec3 fogCol = mix(vec3(0.80, 0.92, 0.98), vec3(1.00, 0.76, 0.44), u_toAutumn);
      fogCol = mix(fogCol, vec3(0.88, 0.94, 0.99), u_toWinter);
      col = mix(col, fogCol, clamp(fogFactor, 0.0, 0.85));
    }
  }

  // 3. Raymarching Cây đại thụ & Xích đu 3D với AABB Fast-Skip
  float t = 100.0;
  float hitSolid = 0.0;
  float hitMat = 0.0;
  vec3 hitP = vec3(0.0);

  float tBoxNear, tBoxFar;
  if (intersectAABB(ro, rd, vec3(-2.7, -1.15, 2.0), vec3(3.6, 2.95, 4.1), tBoxNear, tBoxFar)) {
    t = max(0.4, tBoxNear);
    float maxBoxT = min(tBoxFar, 5.8);
    for (int i = 0; i < 36; i++) {
      if (t > maxBoxT) break;
      vec3 p = ro + rd * t;
      vec2 res = mapSolidScene(p);
      if (res.x < 0.0038) {
        hitSolid = 1.0;
        hitMat = res.y;
        hitP = p;
        break;
      }
      t += max(res.x * 0.90, 0.016);
    }
  }

  if (hitSolid > 0.5) {
    vec3 N = calcSolidNormal(hitP);
    float diff = max(dot(N, sunDir), 0.0);
    float canopyOcc = sampleCanopyShadow(hitP + sunDir * 0.55, u_time, u_leafCov);
    diff *= (1.0 - canopyOcc * 0.82);

    float skyFill = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    float bounceFill = clamp(-N.y * 0.5 + 0.5, 0.0, 1.0);
    float rim = pow(1.0 - max(dot(N, -rd), 0.0), 3.4) * max(dot(N, sunDir) + 0.35, 0.0);

    if (hitMat < 1.5) {
      float bH = barkHeight(hitP);
      float creviceAO = smoothstep(0.15, 0.75, bH);
      float mossMask = smoothstep(0.60, 0.84, noise3(hitP * 4.5)) * clamp(-N.x * 0.65 + 0.35, 0.0, 1.0) * (1.0 - u_snowCov);

      vec3 deepBark = vec3(0.09, 0.055, 0.035);
      vec3 outerBark = vec3(0.28, 0.19, 0.13);
      vec3 baseBark = mix(deepBark, outerBark, creviceAO);
      baseBark = mix(baseBark, vec3(0.16, 0.32, 0.12), mossMask * 0.58);

      vec3 lighting = vec3(0.18, 0.24, 0.28) * skyFill
                    + vec3(0.14, 0.22, 0.14) * bounceFill
                    + sunCol * (diff * 0.96 + rim * 0.60);
      vec3 woodCol = baseBark * lighting * (0.65 + creviceAO * 0.55);

      if (u_snowCov > 0.15 && N.y > 0.34) {
        float snowMask = smoothstep(0.34, 0.68, N.y) * u_snowCov;
        vec3 snowCol = vec3(0.86, 0.91, 0.98) * (0.65 + 0.35 * diff);
        woodCol = mix(woodCol, snowCol, snowMask * 0.94);
      }
      col = woodCol;
    } else if (hitMat < 2.5) {
      float strandWave = sin(hitP.y * 170.0 + hitP.x * 130.0 + hitP.z * 130.0);
      float fineFiber = noise3(hitP * 380.0);
      float fiberShade = 0.72 + strandWave * 0.18 + fineFiber * 0.16;
      vec3 ropeBase = mix(vec3(0.48, 0.35, 0.19), vec3(0.76, 0.60, 0.36), fiberShade);
      col = ropeBase * (vec3(0.26, 0.30, 0.34) + sunCol * (diff * 0.92 + rim * 0.45));
    } else if (hitMat < 3.5) {
      float grain = oakWoodGrain(hitP);
      float edgeWear = pow(1.0 - abs(N.y), 2.0) * 0.25;
      vec3 darkRing = vec3(0.24, 0.12, 0.045);
      vec3 lightOak = vec3(0.68, 0.41, 0.18);
      vec3 plankBase = mix(darkRing, lightOak, grain) + vec3(0.14, 0.09, 0.04) * edgeWear;

      vec3 halfVec = normalize(sunDir - rd);
      float woodSpec = pow(max(dot(N, halfVec), 0.0), 36.0) * 0.32 * (0.5 + 0.5 * grain);

      vec3 plankCol = plankBase * (vec3(0.24, 0.29, 0.33) + sunCol * (diff * 0.96 + rim * 0.42))
                    + sunCol * woodSpec;

      if (u_snowCov > 0.2 && N.y > 0.55) {
        plankCol = mix(plankCol, vec3(0.90, 0.94, 1.0), u_snowCov * 0.92);
      }
      col = plankCol;
    } else {
      vec3 halfVec = normalize(sunDir - rd);
      float metalSpec = pow(max(dot(N, halfVec), 0.0), 64.0) * 1.4;
      vec3 ironBase = vec3(0.14, 0.15, 0.17);
      col = ironBase * (vec3(0.3, 0.35, 0.4) + sunCol * diff) + sunCol * metalSpec;
    }
  }

  // 4. Dây leo rủ có từng cặp lá đối xứng & Vòm tán lá thực vật chân thật
  if (u_leafCov > 0.12) {
    float tVine = (2.66 - ro.z) / max(0.1, rd.z);
    vec3 vPos = ro + rd * tVine;
    float branchAnchorY = mix(1.36, 1.66, clamp((-0.25 - vPos.x) / 2.0, 0.0, 1.0));
    if ((hitSolid < 0.5 || tVine < t) && vPos.x > -2.25 && vPos.x < -0.25 && vPos.y <= branchAnchorY && vPos.y > 0.25) {
      float vineId = floor(vPos.x * 16.0);
      float hasVine = step(0.42, hash11(vineId * 7.3));
      if (hasVine > 0.5) {
        float sway = (sin(u_time * 1.5 + vineId) * 0.045 + u_windGust * 0.18) * (branchAnchorY - vPos.y);
        float centerX = (vineId + 0.5) / 16.0 - sway + sin(vPos.y * 6.0 + vineId) * 0.015;
        float dxVine = vPos.x - centerX;
        float vineDropLen = (0.44 + hash11(vineId) * 0.72) * (0.35 + 0.65 * u_leafCov);
        if (vPos.y > branchAnchorY - vineDropLen) {
          // Thân dây leo mảnh + cặp lá nhỏ mọc 2 bên đốt lá
          float stemMask = 1.0 - smoothstep(0.002, 0.005, abs(dxVine));
          float nodePhase = fract(vPos.y * 14.0 + vineId * 0.37) - 0.5;
          float pairLeaf = length(vec2((abs(dxVine) - 0.014) / 0.014, nodePhase / 0.28));
          if (stemMask > 0.2 || pairLeaf < 1.0) {
            bool isFlower = hash21(vec2(vineId, floor(vPos.y * 14.0))) > 0.72;
            if (u_blossom > 0.25 && isFlower && pairLeaf < 0.9) {
              col = mix(col, vec3(1.06, 0.76, 0.90), u_blossom * 0.95);
            } else {
              vec3 vCol = mix(vec3(0.22, 0.50, 0.14), vec3(0.84, 0.40, 0.12), u_toAutumn);
              float shade = pairLeaf < 1.0 ? (0.85 + 0.25 * (1.0 - pairLeaf)) : 0.65;
              col = mix(col, vCol * shade, 0.94);
            }
          }
        }
      }
    }
  }

  float tCanNear, tCanFar;
  if (u_leafCov > 0.005 && intersectAABB(ro, rd, vec3(-3.6, 0.25, 1.5), vec3(3.9, 3.55, 4.5), tCanNear, tCanFar)) {
    float maxT = hitSolid > 0.5 ? min(t, tCanFar) : tCanFar;
    float tStart = max(1.30, tCanNear);
    if (tStart < maxT) {
      float accumAlpha = 0.0;
      vec3 accumCol = vec3(0.0);
      const int STEPS = 11;
      float dtLeaf = (maxT - tStart) / float(STEPS);

      for (int i = 0; i < STEPS; i++) {
        if (accumAlpha > 0.985) break;
        float curT = tStart + (float(i) + 0.5) * dtLeaf;
        vec3 p = ro + rd * curT;

        float leafTone, crownDepth;
        vec3 leafNormal;
        float dens = sampleCanopyDetailed(p, u_time, u_leafCov, leafTone, leafNormal, crownDepth);

        if (dens > 0.01) {
          // 1. Chiếu sáng vật lý từng cụm lá:
          // - Đổ bóng hốc sâu bên trong tán (crownDepth)
          // - Ánh nắng trực tiếp theo pháp tuyến cụm lá (N dot L)
          // - Ánh sáng bóng râm xanh mát từ bầu trời (Sky Ambient)
          // - Ánh sáng xuyên qua phiến lá mỏng (Subsurface Translucency)
          // - Ánh bóng sáp trên mặt lá (Waxy Leaf Specular Sheen)
          float NdotL = max(dot(leafNormal, sunDir), 0.0);
          float skyLit = clamp(leafNormal.y * 0.5 + 0.5, 0.0, 1.0);
          float shellExposure = smoothstep(0.25, 1.15, crownDepth);
          float sunExposure = clamp((0.28 + 0.72 * shellExposure) * (0.35 + 0.65 * NdotL), 0.0, 1.0);

          vec3 halfVec = normalize(sunDir - rd);
          float leafSpec = pow(max(dot(leafNormal, halfVec), 0.0), 22.0) * 0.34 * shellExposure * (1.0 - u_toAutumn * 0.45);
          float sss = pow(1.0 - dens, 1.3) * clamp(dot(rd, sunDir) * 0.5 + 0.5, 0.0, 1.0) * shellExposure;

          // Bảng màu lá tự nhiên giàu sắc độ thực vật (rêu sẫm trong hốc -> lục bảo -> xanh non đón nắng)
          vec3 lDeepSum   = vec3(0.04, 0.14, 0.06);
          vec3 lShadeSum  = vec3(0.12, 0.32, 0.10);
          vec3 lMidSum    = mix(vec3(0.22, 0.48, 0.13), vec3(0.32, 0.58, 0.15), leafTone);
          vec3 lSunSum    = mix(vec3(0.42, 0.72, 0.17), vec3(0.56, 0.82, 0.21), leafTone);
          vec3 lSssSum    = vec3(0.82, 0.98, 0.32);

          // Bảng màu lá thu chân thật (nâu đỏ trong hốc -> cam đất -> vàng hổ phách -> đỏ thẫm rìa lá)
          vec3 lDeepAut   = vec3(0.18, 0.05, 0.02);
          vec3 lShadeAut  = vec3(0.46, 0.14, 0.04);
          vec3 lMidAut    = mix(vec3(0.76, 0.26, 0.06), vec3(0.88, 0.42, 0.08), leafTone);
          vec3 lSunAut    = mix(vec3(0.98, 0.54, 0.10), vec3(1.04, 0.72, 0.16), leafTone);
          vec3 lSssAut    = vec3(1.16, 0.74, 0.20);

          vec3 sumCol = mix(mix(lDeepSum, lShadeSum, skyLit), mix(lMidSum, lSunSum, leafTone), sunExposure);
          sumCol += lSssSum * sss * 0.42 + sunCol * leafSpec;

          vec3 autCol = mix(mix(lDeepAut, lShadeAut, skyLit), mix(lMidAut, lSunAut, leafTone), sunExposure);
          autCol += lSssAut * sss * 0.42 + sunCol * leafSpec * 0.8;

          vec3 leafCol = mix(sumCol, autCol, u_toAutumn);

          if (u_snowCov > 0.02) {
            leafCol = mix(leafCol, vec3(0.85, 0.90, 0.98), u_snowCov * 0.65);
          }

          if (u_blossom > 0.15) {
            float bNoise = noise3(p * 6.5) * 0.55 + noise3(p * 14.0) * 0.45;
            float bMask = smoothstep(0.48, 0.68, bNoise) * u_blossom;
            vec3 sakura = mix(vec3(0.76, 0.46, 0.62), vec3(1.14, 0.86, 0.96), sunExposure * 0.7 + skyLit * 0.3);
            leafCol = mix(leafCol, sakura, bMask * 0.90);
          }

          // Độ đục cao (0.98) giúp lớp lá ngoài che chắn rõ nét lớp lá trong, tạo chiều sâu 3D sắc sảo
          float stepAlpha = clamp(dens * 0.98, 0.0, 1.0);
          accumCol += (1.0 - accumAlpha) * stepAlpha * leafCol;
          accumAlpha += (1.0 - accumAlpha) * stepAlpha;
        }
      }
      col = mix(col, accumCol / max(accumAlpha, 1e-4), accumAlpha);
    }
  }

  // 5. Tia nắng & Từng chiếc lá thực vật có gân lá bay theo gió rồi rớt xuống đất
  vec2 sunScreen = vec2(-0.88, 0.52);
  vec2 fromSun = vec2(uv.x * aspect, uv.y) - sunScreen;
  float rayAng = atan(fromSun.y, max(0.05, fromSun.x));
  float rayWave = pow(max(0.0, sin(rayAng * 20.0 + 0.4)), 3.0) * 0.55
                + pow(max(0.0, sin(rayAng * 11.0 - 0.8)), 2.2) * 0.35;
  float rayDist = length(fromSun);
  float rayAtten = (1.0 - smoothstep(0.3, 1.9, rayDist)) * smoothstep(0.05, 0.35, rayDist);
  float rayAmt = rayWave * rayAtten * (0.88 + 0.12 * sin(u_time * 1.4 + uv.x * 8.0)) * (u_toWinter > 0.5 ? 0.10 : 0.18);
  col += sunCol * rayAmt;

  bool isSnow = u_toWinter > 0.45;
  bool isSprPetal = u_blossom > 0.25;
  float leafFallAmt = clamp(u_fallIntensity + u_windGust * 0.85 + u_leafCov * 0.12, 0.0, 1.0) * (1.0 - smoothstep(0.55, 0.95, u_toWinter));

  vec2 screenP = vec2(uv.x * aspect, uv.y);

  // A. Lá rơi hình chiếc lá thật (nhọn đầu, có gân sống lá & độ nghiêng 2 nửa phiến lá)
  if (leafFallAmt > 0.02) {
    int activeLeaves = int(12.0 + leafFallAmt * 38.0);
    for (int i = 0; i < 50; i++) {
      if (i >= activeLeaves) break;
      float fi = float(i);
      float h1 = hash11(fi * 17.3 + 3.1);
      float h2 = hash11(fi * 31.7 + 5.9);
      float h3 = hash11(fi * 47.1 + 8.3);
      float h4 = hash11(fi * 61.3 + 1.9);

      float startX = -0.35 + h1 * 1.35;
      float startY = 0.18 + h2 * 0.48;
      float groundStopY = -0.46 - h3 * 0.50;
      float spanY = startY - groundStopY;

      float fallSpeed = 0.052 + h3 * 0.038 + u_windGust * 0.032;
      float cycle = fract(h2 * 3.7 + u_time * fallSpeed);

      float airT = clamp(cycle / 0.78, 0.0, 1.0);
      float horizProgress = pow(airT, 0.78);
      float vertProgress = pow(airT, 1.48);

      float gustPush = -(0.22 + h4 * 0.58) * (0.45 + u_windGust * 1.45);
      float swirlX = sin(u_time * (1.8 + h1 * 1.6) + fi * 2.3) * (0.065 * (1.0 - airT * 0.75));
      float windLiftY = sin(airT * 3.14159) * (0.05 + u_windGust * 0.07) * h4;

      float lx = startX + horizProgress * gustPush + swirlX;
      float ly = startY - vertProgress * spanY + windLiftY * (1.0 - airT);

      float inAir = 1.0 - smoothstep(0.74, 0.80, cycle);
      float spinRot = u_time * (2.4 + h1 * 2.5 + u_windGust * 2.2) + fi * 1.7;
      float groundRestRot = (h4 - 0.5) * 0.35;
      float rot = mix(groundRestRot, spinRot, inAir);

      float airFlip = 0.38 + 0.62 * abs(sin(u_time * 3.2 + fi * 2.5));
      float flipScale = mix(0.45, airFlip, inAir);

      vec2 rel = screenP - vec2(lx, ly);
      float cr = cos(rot), sr = sin(rot);
      vec2 rotRel = vec2(cr * rel.x - sr * rel.y, sr * rel.x + cr * rel.y);

      float leafScale = 1.32 + h3 * 0.45;
      vec2 normLeafP = rotRel / (vec2(0.0175, 0.0092 * flipScale) * leafScale);
      float vein, bladeSide;
      float leafDist = leafSilhouette(normLeafP, vein, bladeSide);

      if (leafDist < 1.0) {
        vec3 sumLeaf = h3 > 0.5 ? vec3(0.34, 0.66, 0.15) : vec3(0.52, 0.78, 0.20);
        vec3 autLeaf = h3 > 0.66 ? vec3(0.98, 0.32, 0.07)
                     : (h3 > 0.33 ? vec3(1.04, 0.60, 0.11) : vec3(0.82, 0.20, 0.05));
        vec3 lCol = mix(sumLeaf, autLeaf, clamp(u_toAutumn * 1.15 + h1 * 0.25, 0.0, 1.0));

        // Đổ bóng 2 nửa phiến lá qua gân sống lá + làm nổi rõ đường gân lá chính giữa
        float halfBladeShade = 1.0 + bladeSide * 0.14 * sin(u_time * 3.2 + fi * 2.5) * inAir;
        lCol *= halfBladeShade;
        lCol = mix(lCol, lCol * 1.28 + vec3(0.06, 0.04, 0.01), vein * 0.55);

        float glint = mix(0.88, 0.84 + 0.28 * sin(u_time * 3.8 + fi * 2.1), inAir);
        float fadeEdge = smoothstep(0.0, 0.06, cycle) * (1.0 - smoothstep(0.88, 1.0, cycle));
        col = mix(col, lCol * glint, 0.96 * fadeEdge);
      }
    }
  }

  // B. Bông tuyết mùa đông, cánh hoa đào mùa xuân & đom đóm mùa hè
  for (int i = 0; i < 28; i++) {
    float fi = float(i);
    float sx = (hash11(fi * 13.7 + 1.1) * 2.0 - 1.0) * aspect;
    float sy = hash11(fi * 29.3 + 2.7) * 2.0 - 1.0;
    float spd = 0.032 + hash11(fi * 41.9) * 0.038;
    float windDrift = isSnow ? -(0.045 + u_windGust * 0.05) : (mod(fi, 2.0) < 1.0 ? -0.014 : 0.014);

    float px = mod(sx + sin(u_time * 1.2 + fi) * 0.06 + u_time * windDrift + aspect, aspect * 2.0) - aspect;
    float py = 1.0 - mod((1.0 - sy) + u_time * spd * (isSnow ? 0.65 : 0.85), 2.0);

    float dPart = length(screenP - vec2(px, py));
    if (isSnow && dPart < 0.009) {
      col = vec3(1.08, 1.10, 1.15);
    } else if (isSprPetal && mod(fi, 2.0) < 1.0 && dPart < 0.0105) {
      col = vec3(1.08, 0.78, 0.92);
    } else if (!isSnow && !isSprPetal && u_toAutumn < 0.35 && py < 0.22 && mod(fi, 2.0) < 1.0 && dPart < 0.0085) {
      float pulse = 0.5 + 0.5 * sin(u_time * 3.2 + fi * 1.9);
      if (pulse > 0.45) col = vec3(1.18, 1.14, 0.65);
    }
  }

  // 6. Tone Mapping & Chuyển đổi sang hạt Pixel Art siêu tốc
  col = acescg(col);
  col = pow(col, vec3(0.95));

  float vig = 1.0 - dot(uv * 0.40, uv * 0.40);
  col *= clamp(0.86 + 0.14 * vig, 0.0, 1.0);

  float dither = bayer4x4Fast(pixelCoord);
  float colorSteps = 28.0;
  col = clamp(col + dither * (0.60 / colorSteps), 0.0, 1.0);
  col = floor(col * colorSteps + 0.5) / colorSteps;

  gl_FragColor = vec4(col, 1.0);
}
`;

function compileShader(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error("Shader compile error:", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

const vs = compileShader(gl.VERTEX_SHADER, VERTEX_SHADER);
const fs = compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
const program = gl.createProgram();
gl.attachShader(program, vs);
gl.attachShader(program, fs);
gl.linkProgram(program);

if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  console.error("Program link error:", gl.getProgramInfoLog(program));
}
gl.useProgram(program);

const quadBuf = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
gl.bufferData(
  gl.ARRAY_BUFFER,
  new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
  gl.STATIC_DRAW
);

const posLoc = gl.getAttribLocation(program, "a_pos");
gl.enableVertexAttribArray(posLoc);
gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

const uResLoc = gl.getUniformLocation(program, "u_res");
const uTimeLoc = gl.getUniformLocation(program, "u_time");
const uToAutumnLoc = gl.getUniformLocation(program, "u_toAutumn");
const uToWinterLoc = gl.getUniformLocation(program, "u_toWinter");
const uLeafCovLoc = gl.getUniformLocation(program, "u_leafCov");
const uSnowCovLoc = gl.getUniformLocation(program, "u_snowCov");
const uBlossomLoc = gl.getUniformLocation(program, "u_blossom");
const uSwingRadLoc = gl.getUniformLocation(program, "u_swingRad");
const uFallIntensityLoc = gl.getUniformLocation(program, "u_fallIntensity");
const uWindGustLoc = gl.getUniformLocation(program, "u_windGust");

const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
const lerp = (a, b, t) => a + (b - a) * (t < 0 ? 0 : t > 1 ? 1 : t);
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

let basePixelW = 480;
let PIXEL_W = 480;
let PIXEL_H = 270;

function handleResize() {
  const w = window.innerWidth;
  const h = window.innerHeight;

  PIXEL_W = basePixelW;
  PIXEL_H = Math.max(200, Math.round(PIXEL_W * (h / w)));

  glCanvas.width = PIXEL_W;
  glCanvas.height = PIXEL_H;
  gl.viewport(0, 0, PIXEL_W, PIXEL_H);

  hudCanvas.width = w;
  hudCanvas.height = h;
}

window.addEventListener("resize", handleResize);
handleResize();

function getSeasonState(cycleT) {
  let name = "spring";
  let toSummer = 0;
  let toAutumn = 0;
  let toWinter = 0;
  let backToSpring = 0;
  let leafCoverage = 1.0;
  let snowCoverage = 0.0;
  let blossomAmount = 0.0;
  let fallIntensity = 0.15;
  let windGust = 0.0;

  if (cycleT < 4.0) {
    name = "spring";
    toSummer = smoothstep(2.5, 4.0, cycleT);
    blossomAmount = 1.0 - toSummer;
    leafCoverage = lerp(0.94, 1.0, toSummer);
    fallIntensity = 0.12;
    windGust = 0.05;
  } else if (cycleT < 9.0) {
    name = "summer";
    toSummer = 1.0;
    leafCoverage = 1.0;
    fallIntensity = 0.18;
    windGust = 0.08;
  } else if (cycleT < 16.5) {
    name = "autumn";
    toSummer = 1.0;
    toAutumn = smoothstep(9.0, 10.6, cycleT);
    windGust = smoothstep(11.5, 13.8, cycleT) * (1.0 - smoothstep(16.2, 17.5, cycleT));
    leafCoverage = 1.0 - smoothstep(11.8, 16.4, cycleT);
    snowCoverage = smoothstep(15.6, 16.6, cycleT) * 0.15;
    fallIntensity = smoothstep(9.2, 11.2, cycleT) * (1.0 - smoothstep(15.8, 16.6, cycleT));
  } else if (cycleT < 22.5) {
    name = "winter";
    toSummer = 1.0;
    toAutumn = 1.0;
    toWinter = smoothstep(16.5, 17.8, cycleT);
    windGust = (1.0 - smoothstep(16.5, 17.6, cycleT)) * 0.85;
    leafCoverage = 0.0;
    snowCoverage = smoothstep(16.4, 18.0, cycleT);
    fallIntensity = 0.0;
  } else {
    name = "spring";
    backToSpring = smoothstep(22.5, 24.0, cycleT);
    blossomAmount = backToSpring;
    leafCoverage = lerp(0.0, 0.94, backToSpring);
    snowCoverage = lerp(1.0, 0.0, backToSpring);
    toSummer = 1.0 - backToSpring;
    toAutumn = 1.0 - backToSpring;
    toWinter = 1.0 - backToSpring;
    fallIntensity = backToSpring * 0.12;
    windGust = 0.05;
  }

  return {
    name,
    toAutumn,
    toWinter,
    leafCoverage,
    snowCoverage,
    blossomAmount,
    fallIntensity,
    windGust,
  };
}

const startTime = performance.now();
let lastFrameTime = startTime;
let slowFrames = 0;

function render(now) {
  const dt = now - lastFrameTime;
  lastFrameTime = now;

  if (dt > 20 && basePixelW > 380) {
    slowFrames++;
    if (slowFrames > 8) {
      basePixelW = Math.max(380, basePixelW - 40);
      handleResize();
      slowFrames = 0;
    }
  }

  const elapsed = (now - startTime) / 1000;
  const cycleT = elapsed % 24.0;
  const season = getSeasonState(cycleT);

  const swingAngleDeg = Math.sin(elapsed * 1.75) * 3.8;
  const swingRad = (swingAngleDeg * Math.PI) / 180;

  gl.uniform2f(uResLoc, PIXEL_W, PIXEL_H);
  gl.uniform1f(uTimeLoc, elapsed);
  gl.uniform1f(uToAutumnLoc, season.toAutumn);
  gl.uniform1f(uToWinterLoc, season.toWinter);
  gl.uniform1f(uLeafCovLoc, season.leafCoverage);
  gl.uniform1f(uSnowCovLoc, season.snowCoverage);
  gl.uniform1f(uBlossomLoc, season.blossomAmount);
  gl.uniform1f(uSwingRadLoc, swingRad);
  gl.uniform1f(uFallIntensityLoc, season.fallIntensity);
  gl.uniform1f(uWindGustLoc, season.windGust);

  gl.drawArrays(gl.TRIANGLES, 0, 6);

  drawHUD(cycleT, season.name, swingAngleDeg);
  requestAnimationFrame(render);
}

function drawHUD(cycleT, seasonName, swingDeg) {
  const w = hudCanvas.width;
  const h = hudCanvas.height;
  hudCtx.clearRect(0, 0, w, h);

  const fontSize = Math.max(13, Math.round(h * 0.018));
  hudCtx.font = `bold ${fontSize}px "Courier New", monospace`;
  hudCtx.fillStyle = "#ffffff";
  hudCtx.shadowColor = "rgba(0, 0, 0, 0.85)";
  hudCtx.shadowBlur = 0;
  hudCtx.shadowOffsetX = 2;
  hudCtx.shadowOffsetY = 2;

  const timeText = `t ${cycleT.toFixed(2).padStart(5, "0")}s`;
  hudCtx.fillText(timeText, w - fontSize * 6.5, fontSize * 1.4);

  const sign = swingDeg >= 0 ? "+" : "";
  const bottomLeft = `${seasonName}   pixel:${PIXEL_W}x${PIXEL_H}   swing ${sign}${swingDeg.toFixed(1)}°`;
  hudCtx.fillText(bottomLeft, fontSize * 1.1, h - fontSize * 1.1);

  hudCtx.shadowOffsetX = 0;
  hudCtx.shadowOffsetY = 0;
}

requestAnimationFrame(render);
