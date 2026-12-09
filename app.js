/* ============================================================
   穹顶 DOME · 球内照片画廊
   相机固定在球心，照片贴附于球体内壁，转动镜头即可环视。
   ============================================================ */
(function () {
  'use strict';

  var THREE = window.THREE;
  var PHOTOS = (Array.isArray(window.PHOTOS) ? window.PHOTOS : []).map(function (p, i) {
    return {
      src: p.src,
      title: p.title || ('照片 ' + String(i + 1).padStart(2, '0')),
      caption: p.caption || '',
      raw: p
    };
  });

  var CFG = {
    radius: 10,
    frameGap: 0.06,         // 同一纬度带上照片之间的缝隙（占画框宽度的比例）
    rowGap: 0.09,           // 纬度带之间的最大间隔（弧度）
    thetaCap: 0.30,     // 天顶/天底留白
    fov: 84,
    fovMin: 34,
    fovMax: 98,
    dragSpeed: 0.0026,
    fpsSensitivity: 0.0021, // 第一人称：每像素鼠标位移对应的转角（弧度）
    popScale: 0.055,        // 选中时照片弹出放大的比例
    popLift: 0.016,         // 选中时照片向观者前移的比例
    haloScale: 1.30,        // 边缘光晕相对照片的尺寸
    wheelYawGain: 0.0042,    // 滚轮每像素 → 水平转角（弧度），可无限 360°
    wheelPitchGain: 0.0032,  // Shift+滚轮 → 俯仰
    zoomGain: 0.03,          // Ctrl/Alt+滚轮 → 视野缩放
    idleDelay: 4200,
    autoSpeed: 0.035,
    // 照片多时降低贴图上限，避免显存占用过大
    maxTexDim: PHOTOS.length > 30 ? 1200 : 1400
  };

  // 触屏设备：无鼠标、无指针锁定，交互走触摸专用路径
  var isTouch = (window.matchMedia && matchMedia('(pointer: coarse)').matches) ||
                (navigator.maxTouchPoints > 0 && !window.matchMedia('(pointer: fine)').matches);

  var $ = function (s) { return document.querySelector(s); };
  // 供 CSS 区分交互模型：触屏显示中央准心、隐藏桌面悬停提示
  if (isTouch) document.body.classList.add('touch-mode');
  var canvas = $('#scene');
  var loaderEl = $('#loader');
  var loaderPct = $('#loader-pct');
  var tooltipEl = $('#tooltip');
  var toastEl = $('#toast');
  var radarCanvas = $('#radar');
  var radarCtx = radarCanvas.getContext('2d');

  /* ---------------- 渲染器 / 场景 ---------------- */

  // 手机 GPU 弱、屏幕小，限制像素比避免高分屏下渲染过载
  var pixelRatio = Math.min(window.devicePixelRatio || 1, isTouch ? 1.5 : 1.75);

  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(window.innerWidth, window.innerHeight);
  if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
    renderer.outputColorSpace = THREE.SRGBColorSpace;
  } else if ('outputEncoding' in renderer && THREE.sRGBEncoding) {
    renderer.outputEncoding = THREE.sRGBEncoding;
  }

  var scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a0807);

  var camera = new THREE.PerspectiveCamera(CFG.fov, window.innerWidth / window.innerHeight, 0.05, 90);
  camera.rotation.order = 'YXZ';

  /* ---------------- 球内壁布局 ----------------
     · 同一条纬度带上的照片紧凑排布：等宽、只留一条细缝，不浪费横向空间
     · 每块画框的高度按自身比例自适应，所以竖的横的可以同带共存，竖向不必齐平
  */

  function slotDir(phi, theta, out) {
    var v = out || new THREE.Vector3();
    var st = Math.sin(theta);
    v.set(-Math.cos(phi) * st, Math.cos(theta), Math.sin(phi) * st);
    return v.normalize();
  }

  // 把照片分配到各条纬度带：先排最"高"的竖图，再轮流发牌。
  // 这样极端竖图不会挤在同一条带里，带与带的高度差不会失控。
  function assignBands(aspects, bandCount) {
    var lists = [];
    for (var i = 0; i < bandCount; i++) lists.push([]);
    var order = aspects.map(function (a, j) { return { a: a, j: j }; })
      .sort(function (x, y) { return x.a - y.a; });
    for (var k = 0; k < order.length; k++) lists[k % bandCount].push(order[k].j);
    return lists;
  }

  // 计算某个纬度带数下的排布
  function layoutBands(aspects, bandCount, rowGap) {
    var lists = assignBands(aspects, bandCount);
    var bands = [];
    var t = CFG.thetaCap;
    for (var r = 0; r < bandCount; r++) {
      var idxs = lists[r];
      if (!idxs.length) continue;
      var cnt = idxs.length;
      // 缝隙按画框宽度的比例算，避免近极区把周长吃光
      var g = CFG.frameGap;
      var dphi = (Math.PI * 2) / (cnt * (1 + g) - g);
      var h = 0.25, sinT = Math.sin(t + h / 2);
      for (var it = 0; it < 24; it++) {
        var wArc = dphi * CFG.radius * sinT;
        var hArc = 0;
        for (var k = 0; k < cnt; k++) hArc = Math.max(hArc, wArc / aspects[idxs[k]]);
        var nh = hArc / CFG.radius;
        var nSin = Math.sin(t + nh / 2);
        var done = Math.abs(nh - h) < 1e-6;
        h = nh; sinT = nSin;
        if (done) break;
      }
      bands.push({
        thetaStart: t, thetaLength: h, thetaC: t + h / 2,
        sin: sinT, dphi: dphi, gapA: dphi * g, idxs: idxs
      });
      t += h + rowGap;   // 带间留白计入实际占用，避免"看起来放得下、实际溢出"
    }
    var covered = bands.length ? (t - CFG.thetaCap - rowGap) : 0;
    return { bands: bands, covered: covered };
  }

  // 生成最终槽位：每张照片一个槽位，画框尺寸按其自身比例算
  function buildLayout(aspects) {
    var span = Math.PI - 2 * CFG.thetaCap;
    var best = null;
    for (var bands = 2; bands <= 18; bands++) {
      var L = layoutBands(aspects, bands, CFG.rowGap);
      if (!L.bands.length || L.covered > span) continue;   // 放不下
      if (!best || L.covered > best.covered) best = L;      // 取最饱满的
    }
    if (!best) best = layoutBands(aspects, 2, 0);

    // 槽位按照片下标入座，保证第 i 张照片一定拿到第 i 个槽位
    var slots = new Array(aspects.length);
    best.bands.forEach(function (band) {
      var offset = 0;
      var base = Math.PI * 1.5 - band.dphi / 2;   // 第一张正对前方
      band.idxs.forEach(function (photoIdx) {
        var nat = aspects[photoIdx];
        var phiC = base + offset + band.dphi / 2;
        offset += band.dphi + band.gapA;
        // 画框的角高：保证球面弧长比例 = 照片比例
        var dtheta = (band.dphi * band.sin) / nat;
        slots[photoIdx] = {
          photoIndex: photoIdx,
          phiC: phiC,
          thetaC: band.thetaC,
          dphi: band.dphi,
          dtheta: dtheta,
          aspect: nat,
          dir: slotDir(phiC, band.thetaC),
          photo: null
        };
      });
    });
    return slots;
  }

  /* ---------------- 背景：暖色展厅穹壁 + 浮尘 ----------------
     照片是暖色调的生活留影，背景用冷蓝星空会把它们衬得像太空站展品。
     这里用程序生成的暖褐球壁：纵向渐变定空间，几处柔光斑造纵深，
     极淡颗粒去塑料感。全程 canvas 生成，零网络请求。               */

  function makeSkyTexture() {
    var W = isTouch ? 512 : 1024;
    var H = isTouch ? 256 : 512;
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var ctx = c.getContext('2d');

    // 纵向渐变：顶暗 → 中段回暖 → 底沉，模拟展厅墙面受光
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0.00, '#0a0807');
    g.addColorStop(0.18, '#14100d');
    g.addColorStop(0.42, '#2c2119');
    g.addColorStop(0.60, '#271c15');
    g.addColorStop(0.82, '#130e0b');
    g.addColorStop(1.00, '#090706');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 几处柔和暖光斑，打破"绕球一圈都一样"的平板感
    var glows = [
      { x: 0.16, y: 0.40, r: 0.34, c: 'rgba(236,170,96,0.24)' },
      { x: 0.49, y: 0.33, r: 0.28, c: 'rgba(255,196,132,0.19)' },
      { x: 0.80, y: 0.47, r: 0.36, c: 'rgba(214,142,84,0.21)' },
      { x: 0.33, y: 0.68, r: 0.26, c: 'rgba(196,138,96,0.15)' }
    ];
    glows.forEach(function (o) {
      var cx = o.x * W, cy = o.y * H, rr = o.r * H * 2.2;
      var rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, rr);
      rg.addColorStop(0, o.c);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    });

    // 极淡胶片颗粒：只为消除纯色渐变的塑料感，强度刻意压得很低
    var img = ctx.getImageData(0, 0, W, H);
    var d = img.data;
    for (var i = 0; i < d.length; i += 4) {
      var n = (Math.random() - 0.5) * 7;
      d[i] += n; d[i + 1] += n * 0.9; d[i + 2] += n * 0.8;
    }
    ctx.putImageData(img, 0, 0);

    var tex = new THREE.CanvasTexture(c);
    if ('colorSpace' in tex && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function makeStarTexture() {
    var c = document.createElement('canvas');
    c.width = c.height = 64;
    var ctx = c.getContext('2d');
    var g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,232,196,1)');
    g.addColorStop(0.25, 'rgba(255,210,160,0.5)');
    g.addColorStop(1, 'rgba(255,190,140,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    return new THREE.CanvasTexture(c);
  }

  (function buildSky() {
    var skyGeo = new THREE.SphereGeometry(CFG.radius * 2.2, 48, 32);
    var sky = new THREE.Mesh(skyGeo, new THREE.MeshBasicMaterial({
      map: makeSkyTexture(), side: THREE.BackSide, depthWrite: false, toneMapped: false
    }));
    sky.renderOrder = -10;
    scene.add(sky);

    var starTex = makeStarTexture();
    // 冷白星点降成稀疏暖色浮尘：有空气感即可，不抢照片的戏
    var layers = [
      { count: 260, r: 17.5, size: 0.09, opacity: 0.42 },
      { count: 90, r: 18.5, size: 0.15, opacity: 0.62 }
    ];
    layers.forEach(function (L) {
      var pos = new Float32Array(L.count * 3);
      for (var i = 0; i < L.count; i++) {
        var u = Math.random() * 2 - 1;
        var th = Math.random() * Math.PI * 2;
        var s = Math.sqrt(1 - u * u);
        pos[i * 3] = L.r * s * Math.cos(th);
        pos[i * 3 + 1] = L.r * u;
        pos[i * 3 + 2] = L.r * s * Math.sin(th);
      }
      var g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      var m = new THREE.PointsMaterial({
        size: L.size, map: starTex, transparent: true, opacity: L.opacity,
        depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true, toneMapped: false
      });
      scene.add(new THREE.Points(g, m));
    });
  })();

  var MATTE_BASE = new THREE.Color(0x17120f);
  var MATTE_HOVER = new THREE.Color(0x332718);

  // 选中照片时露在照片外圈的柔和光晕
  function makeHaloTexture() {
    var W = 320, H = 214;
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var ctx = c.getContext('2d');
    var inset = (1 - 1 / CFG.haloScale) / 2;   // 照片边缘在光晕画幅中的位置
    var x = inset * W, y = inset * H, w = W - 2 * x, h = H - 2 * y;
    var r = Math.min(w, h) * 0.06;
    function roundRect(px, py, pw, ph, pr) {
      ctx.beginPath();
      ctx.moveTo(px + pr, py);
      ctx.arcTo(px + pw, py, px + pw, py + ph, pr);
      ctx.arcTo(px + pw, py + ph, px, py + ph, pr);
      ctx.arcTo(px, py + ph, px, py, pr);
      ctx.arcTo(px, py, px + pw, py, pr);
      ctx.closePath();
    }
    ctx.filter = 'blur(15px)';
    ctx.strokeStyle = 'rgba(240,164,74,0.8)';
    ctx.lineWidth = 16;
    roundRect(x, y, w, h, r); ctx.stroke();
    ctx.filter = 'blur(5px)';
    ctx.strokeStyle = 'rgba(255,216,158,0.95)';
    ctx.lineWidth = 5;
    roundRect(x, y, w, h, r); ctx.stroke();
    ctx.filter = 'none';
    var tex = new THREE.CanvasTexture(c);
    if ('colorSpace' in tex && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  var haloTexture = makeHaloTexture();

  /* ---------------- 面板 ---------------- */

  var EMPTY_FRAME = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="533" viewBox="0 0 800 533">' +
    '<rect x="7" y="7" width="786" height="519" fill="none" stroke="#e8a33d" stroke-opacity="0.26" stroke-width="3" stroke-dasharray="16 14"/>' +
    '<g stroke="#e8a33d" stroke-opacity="0.38" stroke-width="3.4" fill="none" stroke-linecap="round">' +
    '<path d="M400 232v52M374 258h52"/></g></svg>'
  );

  var panels = [];          // 面板视觉对象
  var hitMeshes = [];       // 参与拾取的网格
  var maxAniso = renderer.capabilities.getMaxAnisotropy();

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('无法载入 ' + src)); };
      img.src = src;
    });
  }

  // 照片的裁切与镜像写进几何体 UV，贴图本身保持原样
  // （球面补丁从球内看需镜像，平面展板则不镜像，两者共用同一张贴图）
  function rewriteUV(geo, rx, ry, mirror) {
    var uv = geo.attributes.uv;
    for (var i = 0; i < uv.count; i++) {
      var u = uv.getX(i), v = uv.getY(i);
      var uu = mirror ? (0.5 + (0.5 - u) * rx) : (0.5 + (u - 0.5) * rx);
      var vv = 0.5 + (v - 0.5) * ry;
      uv.setXY(i, uu, vv);
    }
    uv.needsUpdate = true;
  }

  function makeTexture(img, panelAspect) {
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    var source = img;
    if (w > CFG.maxTexDim || h > CFG.maxTexDim) {
      try {
        var scale = CFG.maxTexDim / Math.max(w, h);
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * scale));
        c.height = Math.max(1, Math.round(h * scale));
        var ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        // file:// 下画布可能被标记为跨源，贴图上传会失败 —— 此时退回原图
        var tainted = false;
        try { ctx.getImageData(0, 0, 1, 1); } catch (e) { tainted = true; }
        source = tainted ? img : c;
      } catch (e) { source = img; }
    }
    var tex = (source === img) ? new THREE.Texture(img) : new THREE.CanvasTexture(source);
    if ('colorSpace' in tex && THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = maxAniso;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;

    // cover 裁切
    var nat = w / h;
    var rx = 1, ry = 1;
    if (nat > panelAspect) rx = panelAspect / nat; else ry = nat / panelAspect;
    tex.needsUpdate = true;
    return { tex: tex, rx: rx, ry: ry, nat: nat };
  }

  // 三层球面补丁必须使用不同半径，否则共面 z-fighting 会让贴图碎成噪点
  var R_MATTE = 0.998;   // 背板（最远）
  var R_HALO = 0.992;    // 边缘光晕
  var R_FACE = 0.985;    // 照片本体

  function panelGeo(slot, dphi, dtheta, rScale) {
    var phiStart = slot.phiC - dphi / 2;
    var thetaStart = Math.max(0.001, slot.thetaC - dtheta / 2);
    return new THREE.SphereGeometry(
      CFG.radius * rScale, 28, 18,
      phiStart, dphi,
      thetaStart, Math.min(dtheta, Math.PI - thetaStart)
    );
  }

  var photoGroup = new THREE.Group();
  scene.add(photoGroup);

  var emptyTexPromise = null;

  var slots = [];

  // 降级路径：清单缺失时仍按老方式工作（等全部原图下载完再建布局）
  function buildPanelsLegacy() {
    var total = PHOTOS.length;
    var done = 0;

    // 第一步：把所有照片读进来，拿到每张的原始比例
    return Promise.all(PHOTOS.map(function (entry) {
      return loadImage(entry.src).then(function (img) {
        done++;
        loaderPct.textContent = Math.round((done / total) * 100) + '%';
        return { entry: entry, img: img, nat: (img.naturalWidth || img.width) / (img.naturalHeight || img.height) };
      }).catch(function () {
        done++;
        loaderPct.textContent = Math.round((done / total) * 100) + '%';
        return null;
      });
    })).then(function (items) {
      var valid = items.filter(function (it) { return !!it; });

      // 第二步：按每张的比例算出球壁上的紧凑排布
      slots = buildLayout(valid.map(function (it) { return it.nat; }));

      // 第三步：逐张建面板
      valid.forEach(function (it, i) {
        var slot = slots[i];
        var nat = it.nat;
        var dphi = slot.dphi;
        var dtheta = slot.dtheta;

        // 背板：略大于照片，形成画框
        var matteGeo = panelGeo(slot, dphi * 1.10, dtheta * 1.06, R_MATTE);
        var matte = new THREE.Mesh(matteGeo, new THREE.MeshBasicMaterial({
          color: 0x17120f, side: THREE.BackSide, transparent: true, toneMapped: false
        }));
        photoGroup.add(matte);

        // 边缘光晕：位于照片之后，只在照片外圈露出
        var haloGeo = panelGeo(slot, dphi * CFG.haloScale, dtheta * CFG.haloScale, R_HALO);
        var haloCenter = slot.dir.clone().multiplyScalar(CFG.radius * R_HALO);
        haloGeo.translate(-haloCenter.x, -haloCenter.y, -haloCenter.z);
        var halo = new THREE.Mesh(haloGeo, new THREE.MeshBasicMaterial({
          map: haloTexture, transparent: true, opacity: 0, side: THREE.BackSide,
          blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false
        }));
        halo.position.copy(haloCenter);
        photoGroup.add(halo);

        // 照片本体：几何体平移到自身中心，缩放时才会「原地弹出」而不是被拉向球心
        var faceGeo = panelGeo(slot, dphi, dtheta, R_FACE);
        var faceCenter = slot.dir.clone().multiplyScalar(CFG.radius * R_FACE);
        faceGeo.translate(-faceCenter.x, -faceCenter.y, -faceCenter.z);
        var face = new THREE.Mesh(faceGeo, new THREE.MeshBasicMaterial({
          color: 0xffffff, side: THREE.BackSide, transparent: true, toneMapped: false
        }));
        face.position.copy(faceCenter);
        photoGroup.add(face);

        var p = {
          slot: slot, matte: matte, halo: halo, face: face, print: null,
          faceCenter: faceCenter, haloCenter: haloCenter,
          photo: it.entry, index: i, hover: 0, target: 0, kind: 'photo', aspect: nat
        };
        slot.photo = p;
        panels.push(p);
        hitMeshes.push(face);

        var t = makeTexture(it.img, nat);
        face.material.map = t.tex;
        face.material.needsUpdate = true;
        rewriteUV(faceGeo, t.rx, t.ry, true);   // 球面：从球内看需水平镜像
        p.img = it.img;
        // 同一张照片再配一块「平面展板」贴在墙上：放大推近时由它接管，画面端正不弯
        p.print = buildPrint(slot, dphi, dtheta, t);
      });
    });
  }

  /* ---------------- 分阶段加载 ---------------- */

  // 用尺寸清单即时建好所有面板：布局只依赖宽高比，不需要下载任何图片
  function buildPanelsFromMeta(metas) {
    var valid = [];
    for (var i = 0; i < PHOTOS.length; i++) {
      var m = metas[i];
      if (m && m.w > 0 && m.h > 0) {
        valid.push({ entry: PHOTOS[i], nat: m.w / m.h, meta: m });
      }
    }
    if (valid.length !== PHOTOS.length) return false;   // 清单与照片数不符 → 走降级

    slots = buildLayout(valid.map(function (it) { return it.nat; }));

    valid.forEach(function (it, i) {
      var slot = slots[i];
      var dphi = slot.dphi, dtheta = slot.dtheta;

      var matteGeo = panelGeo(slot, dphi * 1.10, dtheta * 1.06, R_MATTE);
      var matte = new THREE.Mesh(matteGeo, new THREE.MeshBasicMaterial({
        color: 0x17120f, side: THREE.BackSide, transparent: true, toneMapped: false
      }));
      photoGroup.add(matte);

      var haloGeo = panelGeo(slot, dphi * CFG.haloScale, dtheta * CFG.haloScale, R_HALO);
      var haloCenter = slot.dir.clone().multiplyScalar(CFG.radius * R_HALO);
      haloGeo.translate(-haloCenter.x, -haloCenter.y, -haloCenter.z);
      var halo = new THREE.Mesh(haloGeo, new THREE.MeshBasicMaterial({
        map: haloTexture, transparent: true, opacity: 0, side: THREE.BackSide,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false
      }));
      halo.position.copy(haloCenter);
      photoGroup.add(halo);

      var faceGeo = panelGeo(slot, dphi, dtheta, R_FACE);
      var faceCenter = slot.dir.clone().multiplyScalar(CFG.radius * R_FACE);
      faceGeo.translate(-faceCenter.x, -faceCenter.y, -faceCenter.z);
      var face = new THREE.Mesh(faceGeo, new THREE.MeshBasicMaterial({
        color: 0x1c1510, side: THREE.BackSide, transparent: true, toneMapped: false
      }));
      face.position.copy(faceCenter);
      photoGroup.add(face);

      var p = {
        slot: slot, matte: matte, halo: halo, face: face, print: null,
        faceCenter: faceCenter, haloCenter: haloCenter,
        photo: it.entry, index: i, hover: 0, target: 0, kind: 'photo',
        aspect: it.nat, thumb: it.meta.thumb, full: it.entry.src, hq: false
      };
      slot.photo = p;
      panels.push(p);
      hitMeshes.push(face);

      // 画框比例 == 照片比例，cover 裁切系数恒为 1；球面仍需水平镜像
      rewriteUV(faceGeo, 1, 1, true);
      p.print = buildPrint(slot, dphi, dtheta, { tex: null });
    });
    return true;
  }

  // 把一张图的纹理换到球面与平面展板上（两者共用同一个贴图对象）
  function applyPhotoTexture(p, img) {
    var t = makeTexture(img, p.aspect);
    p.face.material.map = t.tex;
    p.face.material.color.set(0xffffff);
    p.face.material.needsUpdate = true;
    p.print.material.map = t.tex;
    p.print.material.needsUpdate = true;
  }

  // 阶段一：缩略图全量并发（总量不到半兆），画面先完整可见
  function loadThumbnails(onProgress) {
    var done = 0;
    return Promise.all(panels.map(function (p) {
      return loadImage(p.thumb).then(function (img) {
        applyPhotoTexture(p, img);
      }).catch(function () { }).then(function () {
        done++;
        if (onProgress) onProgress(done / panels.length);
      });
    }));
  }

  // 阶段二：高清图按当前视线方向优先加载，严格限制并发，避免抢带宽
  var hqQueue = [];
  var hqActive = 0;
  var HQ_CONCURRENCY = 3;

  function pumpHiRes() {
    while (hqActive < HQ_CONCURRENCY && hqQueue.length) {
      // 每次取下一张时重新计算视线方向：用户转身后优先级会跟着变
      var fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
      var best = 0, bestDot = -Infinity;
      for (var i = 0; i < hqQueue.length; i++) {
        var d = hqQueue[i].slot.dir.dot(fwd);
        if (d > bestDot) { bestDot = d; best = i; }
      }
      var p = hqQueue.splice(best, 1)[0];
      (function (panel) {
        hqActive++;
        loadImage(panel.full).then(function (img) {
          if (!panel.hq) { applyPhotoTexture(panel, img); panel.hq = true; }
        }).catch(function () { }).then(function () {
          hqActive--;
          pumpHiRes();
        });
      })(p);
    }
  }

  /* ---------------- 交互状态 ---------------- */

  var state = {
    yaw: 0, pitch: 0,
    velYaw: 0, velPitch: 0,
    fov: CFG.fov,
    mode: 'free',
    focus: null,
    dragging: false,
    moved: 0,
    lastX: 0, lastY: 0,
    pointer: { x: -1, y: -1, inside: false },
    idle: 0,
    autoSpin: false,
    tween: null,
    intro: null,
    hovered: null,
    fps: false,
    selected: null,
    focusFade: 0,
    fovBeforeFocus: CFG.fov
  };

  // 只读调试钩子：URL 带 ?probe=1 时供自动化验证交互，正常访问零影响
  if (location.search.indexOf('probe=1') >= 0) {
    window.__domeProbe = function () {
      return {
        yaw: state.yaw, pitch: state.pitch,
        velYaw: state.velYaw, velPitch: state.velPitch,
        mode: state.mode, focusIndex: state.focus ? state.focus.panel.index : -1,
        reticleOn: !!(reticleEl && reticleEl.classList.contains('on')),
        selectedIndex: state.selected ? state.selected.index : -1
      };
    };
  }

  function yawPitchFromDir(dir) {
    return {
      yaw: Math.atan2(-dir.x, -dir.z),
      pitch: Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1))
    };
  }

  function applyFreeCamera() {
    camera.position.set(0, 0, 0);
    camera.rotation.set(state.pitch, state.yaw, 0);
  }

  /* ---------------- 指针交互 ---------------- */

  // 统一用 Pointer Events 管理触点：单指拖动环视，双指捏合缩放
  var activePointers = {};   // pointerId -> {x, y}
  var pointerCount = 0;
  var pinchDist = 0;
  var suppressClick = false; // 捏合/多指后抑制紧随的 click，避免误进聚焦
  var focusSwipeX = 0;        // 聚焦模式下的水平滑动累积量

  function points() {
    var arr = [];
    for (var id in activePointers) arr.push(activePointers[id]);
    return arr;
  }
  function currentPinch() {
    var pts = points();
    if (pts.length < 2) return 0;
    var dx = pts[0].x - pts[1].x, dy = pts[0].y - pts[1].y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  canvas.addEventListener('pointerdown', function (e) {
    // 右键：退回原视图（触屏无右键）
    if (e.button === 2) {
      e.preventDefault();
      if (state.mode === 'focus') exitFocus();
      return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    state.idle = 0;
    activePointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    pointerCount++;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* 指针锁定下不可用 */ }

    // 第二指落下：立刻中止单指拖动，转入捏合
    if (pointerCount >= 2) {
      state.dragging = false;
      pinchDist = currentPinch();
      suppressClick = true;
      canvas.style.cursor = '';
      return;
    }

    // 第一人称：按下即选中央那张（仅鼠标路径，触屏已禁用第一人称）
    if (state.fps && state.mode === 'free' && !isTouch) {
      var cp = pickCenter();
      if (cp && cp.kind === 'photo') enterFocus(cp);
      else if (cp) toast('这是预留空位 — 把照片放进 photos/ 后运行 node add-photos.mjs');
      return;
    }

    state.dragging = true;
    state.moved = 0;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    focusSwipeX = 0;
    canvas.style.cursor = 'grabbing';
  });

  canvas.addEventListener('pointermove', function (e) {
    state.pointer.x = e.clientX;
    state.pointer.y = e.clientY;
    state.pointer.inside = true;

    if (!activePointers[e.pointerId]) return;
    activePointers[e.pointerId].x = e.clientX;
    activePointers[e.pointerId].y = e.clientY;

    // 双指捏合：按两指间距变化缩放视野
    if (pointerCount >= 2) {
      var d = currentPinch();
      if (pinchDist && d) {
        var k = (d - pinchDist) * 0.06;
        state.fov = THREE.MathUtils.clamp(state.fov + k * 6, CFG.fovMin, CFG.fovMax);
        state.idle = 0;
      }
      pinchDist = d;
      return;
    }

    if (!state.dragging) return;
    var dx = e.clientX - state.lastX;
    var dy = e.clientY - state.lastY;
    state.lastX = e.clientX;
    state.lastY = e.clientY;
    state.moved += Math.abs(dx) + Math.abs(dy);
    state.idle = 0;
    // 聚焦模式：触屏上左右滑动切换照片
    if (state.mode === 'focus') {
      if (isTouch) focusSwipeX += dx;
      return;
    }
    if (isTouch) {
      // 触屏是直接操控：手停画面就停。
      // 桌面用「速度累加 + 每帧 ×0.9 衰减」的惯性手感，累计转角约为瞬时速度的 10 倍；
      // 手指移动会产生十几个 move 事件，速度被堆高，松手后再滑 40 帧 —— 这正是
      // 「随便划一下就跳很多」的来源。这里直接改角度、清空速度，并按 4 倍增益
      // 补偿掉去掉惯性后损失的转角（俯仰再乘 0.6，避免上下划一下就翻到天顶）。
      var gain = 4;
      state.yaw += dx * CFG.dragSpeed * gain;
      state.pitch = THREE.MathUtils.clamp(state.pitch + dy * CFG.dragSpeed * gain * 0.6, -1.45, 1.45);
      state.velYaw = 0;
      state.velPitch = 0;
    } else {
      state.velYaw += dx * CFG.dragSpeed;
      state.velPitch += dy * CFG.dragSpeed;
    }
  });

  function endDrag(e) {
    if (activePointers[e.pointerId]) {
      delete activePointers[e.pointerId];
      pointerCount = Math.max(0, pointerCount - 1);
    }
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    if (pointerCount < 2) pinchDist = 0;
    if (pointerCount === 0) {
      state.dragging = false;
      canvas.style.cursor = '';
      // 聚焦模式松手：水平滑动超过阈值则切换上一张/下一张
      if (isTouch && state.mode === 'focus' && Math.abs(focusSwipeX) > 55) {
        focusStep(focusSwipeX < 0 ? 1 : -1);
        focusSwipeX = 0;
      }
    }
  }
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', function () {
    state.pointer.inside = false;
    if (pointerCount === 0) canvas.style.cursor = '';
  });

  // 滚轮 = 环视球体（可无限 360°），无需按住拖拽
  window.addEventListener('wheel', function (e) {
    var t = e.target;
    if (t && t.closest && t.closest('.sheet')) return;   // 索引/说明面板内的滚动不干预视角
    e.preventDefault();
    state.idle = 0;

    var unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 400 : 1);
    var dy = e.deltaY * unit;
    var dx = e.deltaX * unit;

    // 缩放：Ctrl / Cmd / Alt + 滚轮
    if (e.ctrlKey || e.metaKey || e.altKey) {
      var zoom = (dy + dx) * CFG.zoomGain;
      if (state.mode === 'focus' && state.focus) {
        state.fov = THREE.MathUtils.clamp(state.fov + zoom * 1.2, 26, CFG.fovMax);
      } else {
        state.fov = THREE.MathUtils.clamp(state.fov + zoom, CFG.fovMin, CFG.fovMax);
      }
      return;
    }

    // 俯仰：Shift + 滚轮
    if (e.shiftKey) {
      var pitch = dy * CFG.wheelPitchGain;
      state.pitch = THREE.MathUtils.clamp(state.pitch - pitch, -1.45, 1.45);
      state.velPitch -= pitch * 0.10;
      return;
    }

    // 聚焦状态下，滚轮用来放大/缩小眼前这张照片（长焦变焦，画面始终端正）
    if (state.mode === 'focus' && state.focus) {
      var z2 = (dy + dx) * CFG.zoomGain;
      state.fov = THREE.MathUtils.clamp(state.fov - z2 * 1.2, 26, CFG.fovMax);
      return;
    }

    // 默认：绕球心水平环视，滚动方向即转身方向，可连续转满 360°
    var turn = (dy + dx) * CFG.wheelYawGain;
    state.yaw -= turn;
    state.velYaw -= turn * 0.12;
  }, { passive: false });

  canvas.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    if (state.mode === 'focus') exitFocus();
  });

  canvas.addEventListener('click', function (e) {
    if (suppressClick) { suppressClick = false; return; }  // 捏合后的误触发
    if (state.mode === 'focus') return;
    if (state.fps) return;   // 第一人称下已在 pointerdown 中处理，避免重复触发

    // 触屏：拖动阈值放宽到 14px（手指不如鼠标精确），点空白处不进入无意义的第一人称
    if (state.moved > (isTouch ? 14 : 8)) return;
    // 触屏：以画面中央准心为准，不用触点位置（手指会挡画面、触点也不精确）
    var p = isTouch ? pickCenter() : pickPanel();
    if (!p) {
      if (!isTouch) enterFPS();   // 桌面点空白处 → 第一人称；触屏忽略
      return;
    }
    if (p.kind === 'photo') enterFocus(p);
    else toast('这是预留空位 — 把照片放进 photos/ 后运行 node add-photos.mjs');
  });

  /* ---------------- 第一人称（指针锁定） ---------------- */

  function enterFPS() {
    if (isTouch) return;   // 触屏无指针锁定，第一人称不可用
    if (state.mode === 'focus') exitFocus();
    if (document.pointerLockElement === canvas) return;
    var fallback = function () {
      try {
        var p2 = canvas.requestPointerLock();
        if (p2 && p2.catch) p2.catch(function () { toast('浏览器未允许锁定鼠标，请用 Chrome / Edge 打开'); });
      } catch (e) { toast('浏览器未允许锁定鼠标，请用 Chrome / Edge 打开'); }
    };
    try {
      var req = canvas.requestPointerLock({ unadjustedMovement: true });
      if (req && req.catch) req.catch(fallback);
    } catch (e) { fallback(); }
  }

  function exitFPS() {
    if (document.pointerLockElement === canvas) document.exitPointerLock();
  }

  function toggleFPS() {
    if (state.fps) exitFPS(); else enterFPS();
  }

  document.addEventListener('pointerlockchange', function () {
    var locked = document.pointerLockElement === canvas;
    state.fps = locked;
    document.body.classList.toggle('fps', locked);
    $('#btn-fps').setAttribute('aria-pressed', locked ? 'true' : 'false');
    // 锁定/解锁时鼠标位置不再可信，先把悬停态清掉
    state.pointer.inside = false;
    setHover(null);
    setSelection(null);
  });

  // 指针锁定下：鼠标移动直接带动镜头（CF 式，1:1 无延迟）
  document.addEventListener('mousemove', function (e) {
    if (!state.fps) return;
    var mx = Math.max(-260, Math.min(260, e.movementX || 0));
    var my = Math.max(-260, Math.min(260, e.movementY || 0));
    state.yaw -= mx * CFG.fpsSensitivity;
    state.pitch = THREE.MathUtils.clamp(state.pitch - my * CFG.fpsSensitivity, -1.45, 1.45);
    state.idle = 0;
  });

  $('#btn-fps').addEventListener('click', toggleFPS);

  /* ---------------- 键盘 ---------------- */

  window.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key.toLowerCase();
    if (k === 'escape') {
      if (indexPanel.classList.contains('on')) { toggleIndex(false); return; }
      if (helpPanel.classList.contains('on')) { toggleHelp(false); return; }
      if (state.mode === 'focus') { exitFocus(); return; }
      return;
    }
    if (k === 'g') { toggleIndex(); return; }
    if (k === 'r') { toggleSpin(); return; }
    if (k === 'f') { toggleFullscreen(); return; }
    if (k === 'l') { if (!isTouch) toggleFPS(); return; }
    if (k === '?' || k === '/') { toggleHelp(); return; }
    if (k === 'e' || k === 'enter') {
      if (state.fps) {
        var cp = pickCenter();
        if (cp && cp.kind === 'photo') enterFocus(cp);
        else if (cp) toast('这是预留空位 — 把照片放进 photos/ 后运行 node add-photos.mjs');
      }
      return;
    }
    if (state.mode === 'focus' && (k === 'arrowright' || k === 'arrowdown')) { focusStep(1); e.preventDefault(); return; }
    if (state.mode === 'focus' && (k === 'arrowleft' || k === 'arrowup')) { focusStep(-1); e.preventDefault(); return; }
    if (state.mode === 'free') {
      var step = 0.09;
      if (k === 'arrowleft') { state.yaw += step; state.idle = 0; e.preventDefault(); }
      else if (k === 'arrowright') { state.yaw -= step; state.idle = 0; e.preventDefault(); }
      else if (k === 'arrowup') { state.pitch = THREE.MathUtils.clamp(state.pitch + step * 0.7, -1.45, 1.45); state.idle = 0; e.preventDefault(); }
      else if (k === 'arrowdown') { state.pitch = THREE.MathUtils.clamp(state.pitch - step * 0.7, -1.45, 1.45); state.idle = 0; e.preventDefault(); }
    }
  });

  /* ---------------- 拾取与悬停 ---------------- */

  var raycaster = new THREE.Raycaster();
  var ndc = new THREE.Vector2();

  function pickAt(x, y) {
    ndc.x = x;
    ndc.y = y;
    raycaster.setFromCamera(ndc, camera);
    var hits = raycaster.intersectObjects(hitMeshes, false);
    for (var i = 0; i < hits.length; i++) {
      var obj = hits[i].object;
      for (var j = 0; j < panels.length; j++) {
        if (panels[j].face === obj) return panels[j];
      }
    }
    return null;
  }

  function pickPanel() {
    if (!state.pointer.inside) return null;
    return pickAt((state.pointer.x / window.innerWidth) * 2 - 1, -(state.pointer.y / window.innerHeight) * 2 + 1);
  }

  // 画面中央的隐形指针：优先取正中那块；落在缝隙时取视线最近的一块（8° 内）
  function pickCenter() {
    var exact = pickAt(0, 0);
    if (exact) return exact;
    var fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    var limit = Math.cos(THREE.MathUtils.degToRad(25));
    var best = null, bestDot = limit;
    for (var i = 0; i < panels.length; i++) {
      var d = panels[i].slot.dir.dot(fwd);
      if (d > bestDot) { bestDot = d; best = panels[i]; }
    }
    return best;
  }

  var captionEl = $('#select-caption');
  var reticleEl = $('#reticle');

  // 当前选中的照片：普通模式＝鼠标悬停，第一人称＝画面中央的中轴指针
  function setSelection(p) {
    if (state.selected === p) return;
    state.selected = p;
    for (var i = 0; i < panels.length; i++) panels[i].target = (panels[i] === p) ? 1 : 0;
    captionEl.textContent = p ? (p.kind === 'photo' ? p.photo.title : '空位 · 待添加') : '';
    var aimed = !!p && isTouch && state.mode === 'free';
    // 触屏准心选中时也显示标题；桌面仍只在第一人称显示
    captionEl.classList.toggle('on', aimed || (!!p && state.fps));
    if (reticleEl) reticleEl.classList.toggle('on', aimed);
  }

  function setHover(p) {
    if (state.hovered === p) return;
    state.hovered = p;
    tooltipEl.classList.toggle('on', !!p);
    if (p) {
      tooltipEl.innerHTML = p.kind === 'photo'
        ? p.photo.title + '<em>' + String(p.index + 1).padStart(2, '0') + '</em>'
        : '空位<em>待添加</em>';
    }
  }

  function updateTooltipPos() {
    if (!state.hovered) return;
    tooltipEl.style.transform = 'translate(' + state.pointer.x + 'px,' + state.pointer.y + 'px)';
  }

  /* ---------------- 放大展示：墙上的平面展板 ---------------- */

  // 照片除了贴满球面的弧面版本，再配一块「平面展板」贴在同一位置。
  // 推近放大时由展板接管：镜头是真的推向墙面，照片却是平整端正的一块。
  function buildPrint(slot, dphi, dtheta, t) {
    // 展板与画框同尺寸同比例 → 照片完整呈现，不裁切也不变形
    var w = CFG.radius * Math.sin(slot.thetaC) * dphi;
    var h = CFG.radius * dtheta;
    var geo = new THREE.PlaneGeometry(w, h, 1, 1);
    // 不做 UV 重写 → 贴图完整呈现（平面：方向正常，不镜像）
    var mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      map: t.tex, transparent: true, opacity: 0, side: THREE.DoubleSide, toneMapped: false
    }));
    mesh.position.copy(slot.dir).multiplyScalar(CFG.radius * R_FACE);
    mesh.lookAt(0, 0, 0);                // 法线朝向球心，上方与世界一致
    mesh.visible = false;
    photoGroup.add(mesh);
    mesh.userData.size = { w: w, h: h };
    return mesh;
  }

  // 弧面补丁 ↔ 平面展板 的过渡：k=0 全是弧面，k=1 全是平面
  function setPanelFlat(p, k) {
    if (!p || !p.print) return;
    p.face.material.opacity = 1 - k;
    p.print.material.opacity = k;
    p.print.visible = k > 0.015;
    // 背板是弧面的，近距离会盖住平面展板的四角，推近时一起淡出
    p.matte.material.opacity = 1 - k;
  }

  /* ---------------- 聚焦模式 ---------------- */

  var focusBar = $('#focusbar');
  var focusIdx = $('#focus-idx');
  var focusTotal = $('#focus-total');
  var focusTitle = $('#focus-title');
  var focusCap = $('#focus-cap');

  function enterFocus(p) {
    state.mode = 'focus';
    state.intro = null;          // 入场动画让位给推近
    state.autoSpin = false;
    $('#btn-spin').setAttribute('aria-pressed', 'false');
    exitFPS();   // 放大时释放鼠标锁定，方便使用前后翻页
    var dir = p.slot.dir.clone();
    var ang = yawPitchFromDir(dir);
    state.yaw = ang.yaw;
    state.pitch = ang.pitch;
    // 推近距离：让整块展板刚好落在画面内（留 6% 余量），照片不会变形也不会被裁掉
    var ps = (p.print && p.print.userData.size) ? p.print.userData.size : {
      w: CFG.radius * Math.sin(p.slot.thetaC) * p.slot.dphi,
      h: CFG.radius * p.slot.dtheta
    };
    var pw = ps.w, ph = ps.h;
    var tanV = Math.tan(THREE.MathUtils.degToRad(CFG.fov) / 2);
    var tanH = tanV * camera.aspect;
    var need = Math.max(pw / 2 / (0.94 * tanH), ph / 2 / (0.94 * tanV));
    var wallR = CFG.radius * R_FACE;
    var dist = THREE.MathUtils.clamp(wallR - need, wallR * 0.18, wallR * 0.92);
    state.focus = { panel: p, dist: dist };
    state.fovBeforeFocus = state.fov;
    state.hovered = null;
    setHover(null);
    setSelection(null);
    document.body.classList.add('focusing');
    focusTitle.textContent = p.photo.title;
    focusCap.textContent = p.photo.caption || '';
    focusIdx.textContent = String(p.index + 1).padStart(2, '0');
    focusTotal.textContent = String(PHOTOS.length).padStart(2, '0');
    focusBar.classList.add('on');
    focusBar.setAttribute('aria-hidden', 'false');
    moveFocusCamera(true);
  }

  // 聚焦镜头朝向：始终以「世界上方」为上方向，照片就不会歪
  function focusQuaternion(dir, dist) {
    var eye = dir.clone().multiplyScalar(dist);
    var target = dir.clone().multiplyScalar(CFG.radius);
    var up = Math.abs(dir.y) > 0.985 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
    var m = new THREE.Matrix4().lookAt(eye, target, up);
    return new THREE.Quaternion().setFromRotationMatrix(m);
  }

  function moveFocusCamera(animate) {
    if (!state.focus) return;
    var p = state.focus.panel;
    var dir = p.slot.dir.clone();
    var toPos = dir.clone().multiplyScalar(state.focus.dist);
    var toQuat = focusQuaternion(dir, state.focus.dist);
    if (animate) {
      state.tween = {
        fromPos: camera.position.clone(), toPos: toPos,
        fromQuat: camera.quaternion.clone(), toQuat: toQuat,
        t: 0, dur: 0.85, onDone: null
      };
    } else {
      camera.position.copy(toPos);
      camera.quaternion.copy(toQuat);
    }
  }

  function exitFocus() {
    if (state.mode !== 'focus') return;
    state.mode = 'free';
    var toQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(state.pitch, state.yaw, 0, 'YXZ'));
    state.tween = {
      fromPos: camera.position.clone(), toPos: new THREE.Vector3(0, 0, 0),
      fromQuat: camera.quaternion.clone(), toQuat: toQuat,
      fromFov: state.fov, toFov: state.fovBeforeFocus || CFG.fov,
      t: 0, dur: 0.75, onDone: function () { state.focus = null; }
    };
    focusBar.classList.remove('on');
    focusBar.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('focusing');
  }

  function focusStep(delta) {
    if (!state.focus) return;
    var order = panels.filter(function (p) { return p.kind === 'photo'; });
    var cur = order.indexOf(state.focus.panel);
    var next = order[(cur + delta + order.length) % order.length];
    if (next) {
      setPanelFlat(state.focus.panel, 0);   // 旧照片恢复成弧面
      state.focus.panel = next;
      state.focusFade = 0;
      focusTitle.textContent = next.photo.title;
      focusCap.textContent = next.photo.caption || '';
      focusIdx.textContent = String(next.index + 1).padStart(2, '0');
      moveFocusCamera(true);
    }
  }

  $('#focus-prev').addEventListener('click', function () { focusStep(-1); });
  $('#focus-next').addEventListener('click', function () { focusStep(1); });
  $('#focus-close').addEventListener('click', function () { exitFocus(); });

  /* ---------------- 影像索引 ---------------- */

  var indexPanel = $('#index-panel');
  var indexGrid = $('#index-grid');

  function buildIndex() {
    indexGrid.innerHTML = '';
    PHOTOS.forEach(function (p, i) {
      var fig = document.createElement('figure');
      fig.className = 'index-item';
      fig.style.margin = '0';
      var img = document.createElement('img');
      img.src = p.src;
      img.alt = p.title;
      img.loading = 'lazy';
      var cap = document.createElement('figcaption');
      cap.innerHTML = '<em style="font-style:normal">' + p.title + '</em><span>' + String(i + 1).padStart(2, '0') + '</span>';
      fig.appendChild(img);
      fig.appendChild(cap);
      fig.addEventListener('click', function () {
        toggleIndex(false);
        var panel = panels.filter(function (x) { return x.kind === 'photo' && x.photo === p; })[0];
        if (panel) enterFocus(panel);
      });
      indexGrid.appendChild(fig);
    });
    if (!PHOTOS.length) {
      var empty = document.createElement('p');
      empty.style.color = 'var(--ink-faint)';
      empty.style.fontSize = '13px';
      empty.textContent = '还没有照片。把图片放进 photos/ 目录后运行 node add-photos.mjs。';
      indexGrid.appendChild(empty);
    }
  }

  function toggleIndex(force) {
    var on = force === undefined ? !indexPanel.classList.contains('on') : force;
    indexPanel.classList.toggle('on', on);
    indexPanel.setAttribute('aria-hidden', on ? 'false' : 'true');
  }

  $('#btn-index').addEventListener('click', function () { toggleIndex(); });
  $('#index-close').addEventListener('click', function () { toggleIndex(false); });

  /* ---------------- 说明面板 ---------------- */

  var helpPanel = $('#help-panel');
  function toggleHelp(force) {
    var on = force === undefined ? !helpPanel.classList.contains('on') : force;
    helpPanel.classList.toggle('on', on);
    helpPanel.setAttribute('aria-hidden', on ? 'false' : 'true');
  }
  $('#btn-help').addEventListener('click', function () { toggleHelp(); });
  $('#help-close').addEventListener('click', function () { toggleHelp(false); });

  /* ---------------- 自动旋转 / 全屏 ---------------- */

  function toggleSpin() {
    state.autoSpin = !state.autoSpin;
    $('#btn-spin').setAttribute('aria-pressed', state.autoSpin ? 'true' : 'false');
    state.idle = 0;
  }
  $('#btn-spin').addEventListener('click', toggleSpin);

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      (document.documentElement.requestFullscreen || function () {}).call(document.documentElement);
    } else if (document.exitFullscreen) {
      document.exitFullscreen();
    }
  }
  $('#btn-full').addEventListener('click', toggleFullscreen);

  /* ---------------- 轻提示 ---------------- */

  var toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 3200);
  }

  /* ---------------- 方位雷达 ---------------- */

  function drawRadar() {
    var S = radarCanvas.width;
    var cx = S / 2, cy = S / 2, RR = S / 2 - 16;
    radarCtx.clearRect(0, 0, S, S);

    radarCtx.strokeStyle = 'rgba(255,255,255,0.07)';
    radarCtx.lineWidth = 2;
    [0.34, 0.67, 1].forEach(function (k) {
      radarCtx.beginPath();
      radarCtx.arc(cx, cy, RR * k, 0, Math.PI * 2);
      radarCtx.stroke();
    });

    var fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    var right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    var up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);

    panels.forEach(function (p) {
      if (p.kind !== 'photo') return;
      var dir = p.slot.dir;
      var dot = THREE.MathUtils.clamp(dir.dot(fwd), -1, 1);
      var ang = Math.acos(dot);
      var rel = dir.clone().sub(fwd.clone().multiplyScalar(dot));
      if (rel.lengthSq() < 1e-8) rel.set(0, 0, 0); else rel.normalize();
      var a = Math.atan2(rel.dot(right), rel.dot(up));
      var rad = Math.min(1, ang / (Math.PI / 2)) * RR;
      var x = cx + Math.sin(a) * rad;
      var y = cy - Math.cos(a) * rad;
      var hot = (state.hovered === p) || (state.focus && state.focus.panel === p);
      radarCtx.beginPath();
      radarCtx.arc(x, y, hot ? 7 : 3.6, 0, Math.PI * 2);
      radarCtx.fillStyle = hot ? 'rgba(232,163,61,0.95)' : 'rgba(232,236,244,0.42)';
      radarCtx.fill();
      if (hot) {
        radarCtx.strokeStyle = 'rgba(232,163,61,0.45)';
        radarCtx.lineWidth = 2;
        radarCtx.beginPath();
        radarCtx.arc(x, y, 13, 0, Math.PI * 2);
        radarCtx.stroke();
      }
    });

    radarCtx.beginPath();
    radarCtx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    radarCtx.fillStyle = 'rgba(232,163,61,0.9)';
    radarCtx.fill();
  }

  /* ---------------- 主循环 ---------------- */

  var clock = new THREE.Clock();
  var easeInOut = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; };
  var pickTimer = 0, radarTimer = 0, perfAcc = 0, perfFrames = 0;

  function animate() {
    requestAnimationFrame(animate);
    var dt = Math.min(clock.getDelta(), 0.05);
    var t = clock.getElapsedTime();

    if (state.tween) {
      var tw = state.tween;
      tw.t = Math.min(1, tw.t + dt / tw.dur);
      var e = easeInOut(tw.t);
      camera.position.lerpVectors(tw.fromPos, tw.toPos, e);
      camera.quaternion.slerpQuaternions(tw.fromQuat, tw.toQuat, e);
      if (tw.fromFov !== undefined) state.fov = tw.fromFov + (tw.toFov - tw.fromFov) * e;
      if (tw.t >= 1 && tw.onDone) tw.onDone();
      if (tw.t >= 1) state.tween = null;
    } else if (state.mode === 'free') {
      // 入场缓动：只在这里驱动镜头，放大时立即让位
      if (state.intro) {
        state.intro.t = Math.min(1, state.intro.t + dt / 1.6);
        var ie = easeInOut(state.intro.t);
        state.yaw = state.intro.fromYaw + (state.intro.toYaw - state.intro.fromYaw) * ie;
        state.pitch = state.intro.fromPitch + (state.intro.toPitch - state.intro.fromPitch) * ie;
        if (state.intro.t >= 1) state.intro = null;
      }
      state.idle += dt * 1000;
      if (state.autoSpin || (state.idle > CFG.idleDelay && !state.dragging && !state.fps && !matchReducedMotion())) {
        state.yaw += CFG.autoSpeed * dt * (state.autoSpin ? 1 : 0.45);
      }
      if (!state.dragging) {
        state.yaw += state.velYaw;
        state.pitch = THREE.MathUtils.clamp(state.pitch + state.velPitch, -1.45, 1.45);
        state.velYaw *= 0.90;
        state.velPitch *= 0.90;
      }
      applyFreeCamera();
    }

    if (camera.fov !== state.fov) {
      camera.fov = state.fov;
      camera.updateProjectionMatrix();
    }

    // 悬停与选中（射线检测限频到 ~30Hz，避免每帧对上百个网格做拾取）
    pickTimer += dt;
    if (state.mode === 'free' && pickTimer >= 0.033) {
      pickTimer = 0;
      if (state.fps) {
        setHover(null);
        setSelection(pickCenter());
      } else if (isTouch) {
        // 触屏准心常驻中央：转动视角即瞄准，实时高亮对准的照片，轻点确认
        setHover(null);
        setSelection(pickCenter());
      } else if (state.dragging) {
        setHover(null);
        setSelection(null);
      } else if (state.pointer.inside) {
        var hp = pickPanel();
        setHover(hp);
        setSelection(hp);
      }
    }
    updateTooltipPos();
    panels.forEach(function (p) {
      var diff = p.target - p.hover;
      if (Math.abs(diff) < 0.002) return;   // 已稳定的面板不再触碰，避免每帧更新上百个材质
      p.hover += diff * Math.min(1, dt * 9);
      var h = p.hover;
      p.halo.material.opacity = h * 0.9;
      var s = 1 + CFG.popScale * h;
      p.face.scale.setScalar(s);
      p.face.position.copy(p.faceCenter).multiplyScalar(1 - CFG.popLift * h);
      p.halo.scale.setScalar(s);
      p.halo.position.copy(p.haloCenter).multiplyScalar(1 - CFG.popLift * 0.5 * h);
      if (p.kind === 'photo') {
        var b = 1 + h * 0.06;
        p.face.material.color.setRGB(b, b, b);
      }
      p.matte.material.color.lerpColors(MATTE_BASE, MATTE_HOVER, h);
    });

    radarTimer += dt;
    if (radarTimer >= 0.08) { radarTimer = 0; drawRadar(); }

    // 放大视图：镜头推向墙面时，照片从弧面平滑切换成平面展板
    if (state.focus) {
      var fp = state.focus.panel;
      var wantF = state.mode === 'focus' ? 1 : 0;
      state.focusFade += (wantF - state.focusFade) * Math.min(1, dt * 6);
      setPanelFlat(fp, state.focusFade);
    }

    // 掉帧自适应：连续低帧时降低渲染分辨率
    perfAcc += dt; perfFrames++;
    if (perfAcc >= 2) {
      var avg = perfAcc / perfFrames;
      if (avg > 0.028 && pixelRatio > 1.0) {
        pixelRatio = Math.max(1.0, pixelRatio - 0.25);
        renderer.setPixelRatio(pixelRatio);
        resize();
      }
      perfAcc = 0; perfFrames = 0;
    }

    renderer.render(scene, camera);
  }

  function matchReducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  /* ---------------- 尺寸 ---------------- */

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);

  /* ---------------- 启动 ---------------- */

  $('#photo-count').textContent = String(PHOTOS.length);
  buildIndex();

  var metas = window.PHOTO_META;
  if (metas && buildPanelsFromMeta(metas)) {
    // 主路径：面板已即时建好，先加载缩略图铺满画面，再按视线补高清
    var first = panels.filter(function (p) { return p.kind === 'photo'; })[0];
    if (first) {
      var ang = yawPitchFromDir(first.slot.dir);
      state.yaw = ang.yaw + 0.5;
      state.pitch = ang.pitch;
      state.intro = { fromYaw: state.yaw, toYaw: ang.yaw, fromPitch: state.pitch, toPitch: ang.pitch, t: 0 };
    }
    applyFreeCamera();

    loadThumbnails(function (frac) {
      loaderPct.textContent = Math.round(frac * 100) + '%';
    }).then(function () {
      loaderEl.classList.add('done');
      hqQueue = panels.filter(function (p) { return p.kind === 'photo'; });
      pumpHiRes();
    });
  } else {
    // 降级路径：没有清单或清单过期时，退回原来的全量加载
    applyFreeCamera();
    buildPanelsLegacy().then(function () {
      loaderEl.classList.add('done');
    });
  }
  if (!PHOTOS.length) toast('photos/ 目录是空的 — 放入照片后运行 node add-photos.mjs');

  // 入场缓动
  animate();

})();
