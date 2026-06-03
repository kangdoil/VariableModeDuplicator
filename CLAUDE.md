# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트 개요

Figma 플러그인 — 선택된 프레임의 Variable Collection Mode 조합을 카르테시안 곱으로 자동 복제 생성합니다.

## 파일 구조

- **`code.js`** — Figma 플러그인 메인 프로세스 (Figma Plugin API 실행 환경)
- **`ui.html`** — 플러그인 UI (단일 파일에 CSS·JS 포함, iframe으로 실행)
- **`manifest.json`** — 플러그인 메타데이터 및 권한 설정

## 개발 및 실행

빌드 도구 없음. Figma 데스크톱 앱에서 직접 실행합니다.

```
Figma 앱 → 플러그인 → 개발 → 플러그인 가져오기 → manifest.json 선택
```

수정 후 플러그인 창에서 `Cmd+Option+P` (재실행) 또는 새로고침으로 반영 확인.

## 아키텍처

### 프로세스 간 통신

Figma 플러그인은 두 개의 격리된 실행 환경으로 구성됩니다.

```
code.js (Figma API 접근 가능)  ←→  ui.html (DOM/JS, Figma API 접근 불가)
  figma.ui.postMessage()              parent.postMessage()
  figma.ui.onmessage                  window.onmessage
```

**메시지 타입:**
| 방향 | type | 설명 |
|------|------|------|
| code → ui | `collections` | 감지된 컬렉션 목록 + 프레임 정보 전달 |
| code → ui | `error` | 오류 메시지 전달 |
| code → ui | `done` | 생성 완료 + 생성 수 전달 |
| ui → code | `analyze` | 선택 프레임 재분석 요청 |
| ui → code | `generate` | 프레임 생성 요청 (selectedCollectionIds, selectedCollections) |

### 핵심 로직 흐름 (code.js)

1. **감지** — `analyzeSelection()`: 선택 프레임을 순회하며 `explicitVariableModes`(1차)와 `boundVariables`(2차 보완)에서 collectionId를 수집 → `getVariableCollectionByIdAsync()`로 컬렉션 상세 조회
2. **생성** — `generateFrames()`: UI에서 받은 활성 모드 목록으로 카르테시안 곱(`cartesian()`) 계산 → 조합별 프레임 clone → `setExplicitVariableModes()` 적용
3. **자동 재감지** — `figma.on('selectionchange', analyzeSelection)`: 캔버스 선택 변경 시 자동 재분석

### 모드 제외 기능 (ui.html)

- `excludedModes: Map<collectionId, Set<modeId>>` — UI에서 제외한 모드 상태 관리
- generate 시 `selectedCollections: { collectionId, activeModeIds[] }[]` 형태로 code.js에 전달
- code.js는 `activeModeMap`으로 필터링 후 카르테시안 곱 계산

### Variable 조회 전략

로컬/라이브러리 모두 대응하기 위해 `explicitVariableModes`를 우선 사용합니다. 복사된 프레임은 로컬 Variable 조회(`getVariableById`)가 실패할 수 있지만 `explicitVariableModes`의 collectionId → modeId 매핑은 유지되므로 이 방식이 가장 신뢰도 높습니다.

## 주요 제약 사항

- `networkAccess.allowedDomains: ["none"]` — 외부 네트워크 접근 완전 차단
- `<html translate="no" class="notranslate">` — Google 번역 확장프로그램의 CSP 위반 방지 (Figma 심사 환경 대응)
- Figma Plugin API `1.0.0` 기준 (`setExplicitVariableModes` 사용, 구버전은 `setExplicitVariableModeForCollection` fallback)
