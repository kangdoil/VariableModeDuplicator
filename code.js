// ─────────────────────────────────────────────────────────────
//  Variable Mode Duplicator — code.js
//  선택된 프레임의 explicitVariableModes를 직접 읽어
//  로컬/라이브러리 Collection 여부에 관계없이 Mode 조합으로 프레임을 자동 생성
// ─────────────────────────────────────────────────────────────

figma.showUI(__html__, { width: 360, height: 560, title: "Variable Mode Duplicator" });

// ── 유틸: 노드 트리를 순회하며 explicitVariableModes 수집 ──
// boundVariables 대신 explicitVariableModes를 우선 수집한다.
// 복사된 프레임은 로컬 Variable 조회가 불가능하지만
// explicitVariableModes의 collectionId → modeId 매핑은 그대로 살아 있다.
function collectExplicitModes(node, modeMap = new Map()) {
  // explicitVariableModes: { [collectionId]: modeId }
  if (node.explicitVariableModes) {
    for (const [collectionId, modeId] of Object.entries(node.explicitVariableModes)) {
      if (!modeMap.has(collectionId)) {
        modeMap.set(collectionId, modeId);
      }
    }
  }

  if ("children" in node) {
    for (const child of node.children) {
      collectExplicitModes(child, modeMap);
    }
  }

  return modeMap;
}

// ── 유틸: boundVariables에서 사용된 collectionId 수집 (보조) ──
// getVariableByIdAsync를 사용해 로컬·라이브러리 모두 시도한다.
async function collectBoundCollectionIds(node, ids = new Set()) {
  if (node.boundVariables) {
    for (const value of Object.values(node.boundVariables)) {
      const bindings = Array.isArray(value) ? value : [value];
      for (const binding of bindings) {
        if (binding && binding.id) {
          try {
            const variable = await figma.variables.getVariableByIdAsync(binding.id);
            if (variable) {
              ids.add(variable.variableCollectionId);
            }
          } catch (_) {}
        }
      }
    }
  }

  if ("children" in node) {
    for (const child of node.children) {
      await collectBoundCollectionIds(child, ids);
    }
  }

  return ids;
}

// ── 유틸: 배열의 카르테시안 곱 ──
function cartesian(arrays) {
  return arrays.reduce(
    (acc, arr) => acc.flatMap((combo) => arr.map((item) => combo.concat([item]))),
    [[]]
  );
}

// ── 선택 프레임 분석 및 Collection 감지 ──
async function analyzeSelection() {
  const selection = figma.currentPage.selection;

  if (selection.length === 0) {
    figma.ui.postMessage({ type: "error", message: "프레임을 선택해주세요." });
    return;
  }

  const frames = selection.filter(
    (n) => n.type === "FRAME" || n.type === "COMPONENT" || n.type === "INSTANCE"
  );

  if (frames.length === 0) {
    figma.ui.postMessage({ type: "error", message: "프레임(Frame)을 선택해주세요." });
    return;
  }

  // ── Step 1: explicitVariableModes에서 collectionId 수집 ──
  // 복사된 프레임에서도 이 값은 유지되므로 가장 신뢰도 높은 소스
  const explicitCollectionIds = new Set();
  for (const frame of frames) {
    const modeMap = collectExplicitModes(frame);
    for (const collectionId of modeMap.keys()) {
      explicitCollectionIds.add(collectionId);
    }
  }

  // ── Step 2: boundVariables에서 추가 collectionId 수집 (보완) ──
  const boundCollectionIds = new Set();
  for (const frame of frames) {
    await collectBoundCollectionIds(frame, boundCollectionIds);
  }

  // 두 소스 합산
  const allCollectionIds = new Set();
  explicitCollectionIds.forEach(function(id) { allCollectionIds.add(id); });
  boundCollectionIds.forEach(function(id) { allCollectionIds.add(id); });

  if (allCollectionIds.size === 0) {
    figma.ui.postMessage({ type: "error", message: "선택된 프레임에 Variable Mode가 없습니다." });
    return;
  }

  // ── Step 3: collectionId로 Collection 직접 조회 ──
  // getVariableCollectionByIdAsync는 로컬 + 라이브러리 모두 지원한다.
  const collectionsData = [];

  for (const collectionId of allCollectionIds) {
    try {
      const col = await figma.variables.getVariableCollectionByIdAsync(collectionId);
      if (col && col.modes && col.modes.length >= 2) {
        collectionsData.push({
          id: col.id,
          name: col.name,
          modes: col.modes.map((m) => ({ modeId: m.modeId, name: m.name })),
          defaultModeId: col.defaultModeId,
        });
      }
    } catch (_) {
      // 조회 실패한 collectionId는 스킵 (삭제된 라이브러리 등)
    }
  }

  if (collectionsData.length === 0) {
    figma.ui.postMessage({
      type: "error",
      message: "Variable Collection을 불러올 수 없습니다.\n라이브러리 연결 상태를 확인해주세요.",
    });
    return;
  }

  figma.ui.postMessage({
    type: "collections",
    collections: collectionsData,
    frameCount: frames.length,
    frameNames: frames.map((f) => f.name),
  });
}

// ── 프레임 생성 ──
async function generateFrames({ selectedCollectionIds, selectedCollections }) {
  const selection = figma.currentPage.selection;
  const frames = selection.filter(
    (n) => n.type === "FRAME" || n.type === "COMPONENT" || n.type === "INSTANCE"
  );

  if (frames.length === 0) {
    figma.notify("프레임을 선택해주세요.");
    return;
  }

  if (!selectedCollectionIds || selectedCollectionIds.length === 0) {
    figma.ui.postMessage({ type: "error", message: "Collection을 하나 이상 선택해주세요." });
    return;
  }

  // 활성 모드 맵: collectionId → Set<modeId> (UI에서 제외된 모드 반영)
  const activeModeMap = new Map();
  if (selectedCollections && selectedCollections.length > 0) {
    for (const sc of selectedCollections) {
      activeModeMap.set(sc.collectionId, new Set(sc.activeModeIds));
    }
  }

  // 선택된 Collection 조회 (로컬·라이브러리 모두 대응)
  const collectionsWithModes = [];
  for (const id of selectedCollectionIds) {
    try {
      const col = await figma.variables.getVariableCollectionByIdAsync(id);
      if (col) {
        // activeModeMap이 있으면 활성 모드만 필터링, 없으면 모두 사용
        const activeModes = activeModeMap.has(id)
          ? col.modes.filter((m) => activeModeMap.get(id).has(m.modeId))
          : col.modes;
        if (activeModes.length >= 1) {
          collectionsWithModes.push({ id: col.id, name: col.name, modes: activeModes });
        }
      }
    } catch (_) {}
  }

  if (collectionsWithModes.length === 0) {
    figma.notify("확인 후 다시 시도하세요.");
    return;
  }

  // 카르테시안 곱으로 Mode 조합 생성
  const modeArrays = collectionsWithModes.map((c) =>
    c.modes.map((m) => ({ collectionId: c.id, collectionName: c.name, mode: m }))
  );
  const combinations = cartesian(modeArrays);

  await figma.loadFontAsync({ family: "Inter", style: "Regular" });

  const GAP = 80;
  const generatedNodes = [];

  for (const sourceFrame of frames) {
    let nextX = sourceFrame.x + sourceFrame.width + GAP;
    const baseY = sourceFrame.y;

    for (const combo of combinations) {
      const clone = sourceFrame.clone();
      figma.currentPage.appendChild(clone);

      // ── 핵심 변경: setExplicitVariableModeForCollection 대신
      //    explicitVariableModes 객체를 직접 조작 ──
      // 기존 explicitVariableModes를 복사한 뒤 각 Collection의 modeId를 덮어씀
      // → 로컬 Collection 객체 없이도 modeId 문자열만으로 적용 가능
      const existingModes = Object.assign({}, clone.explicitVariableModes || {});

      for (const { collectionId, mode } of combo) {
        existingModes[collectionId] = mode.modeId;
      }

      // Figma API: setExplicitVariableModes(모드맵) — 1.0.0 이상 지원
      // 이 메서드는 Collection 객체가 아닌 ID 문자열로 직접 매핑할 수 있어
      // 라이브러리 Variable이 있는 복사 프레임에서도 정상 동작한다.
      try {
        clone.setExplicitVariableModes(existingModes);
      } catch (e) {
        // fallback: 구버전 API 대응 — Collection 객체로 시도
        for (const { collectionId, mode } of combo) {
          try {
            const col = await figma.variables.getVariableCollectionByIdAsync(collectionId);
            if (col) {
              clone.setExplicitVariableModeForCollection(col, mode.modeId);
            }
          } catch (_) {}
        }
      }

      // 이름 규칙: {frameName} / {CollectionName}_{ModeName} / ...
      const modeParts = combo.map(
        ({ collectionName, mode }) => `${collectionName}_${mode.name}`
      );
      clone.name = `${sourceFrame.name} / ${modeParts.join(" / ")}`;

      // 위치 (가로 정렬)
      clone.x = nextX;
      clone.y = baseY;
      nextX = clone.x + clone.width + GAP;

      generatedNodes.push(clone);
    }
  }

  if (generatedNodes.length === 0) {
    figma.notify("프레임 생성에 실패했습니다.");
    return;
  }

  figma.currentPage.selection = generatedNodes;
  figma.viewport.scrollAndZoomIntoView(generatedNodes);

  figma.ui.postMessage({ type: "done", count: generatedNodes.length });
}

// ── 메시지 라우터 ──
figma.ui.onmessage = async (msg) => {
  switch (msg.type) {
    case "analyze":
      await analyzeSelection();
      break;
    case "generate":
      await generateFrames(msg);
      break;
    case "close":
      figma.closePlugin();
      break;
  }
};

// 플러그인 시작 시 자동 분석
analyzeSelection();

// 캔버스 선택 변경 시 자동 재분석
figma.on('selectionchange', analyzeSelection);
