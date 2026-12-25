"""Automated benchmark for the 60-sample official DsLMF+ subset & roster CSV.

Uses Flask test_client against POST /scan so preprocessing, caching, JSON retry,
mutual-exclusion arbitration, and Agent 2 escalation match production behavior.
"""
from __future__ import annotations

import argparse
import base64
import csv
import io
import json
import os
import sys
import time
from collections import Counter
from datetime import date
from pathlib import Path

from PIL import Image

import app

ALL_CODES = list(app.RISKS.keys())


def _split_ids(raw: str) -> set[str]:
    return {x.strip() for x in (raw or "").split(";") if x.strip()}


def load_manifest_gt(dataset_dir: Path) -> list[dict]:
    manifest_path = dataset_dir / "manifest.csv"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"找不到 manifest.csv：{manifest_path}")

    samples: list[dict] = []
    with manifest_path.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            sid = (row.get("sample_id") or "").strip()
            if not sid:
                continue
            group = (row.get("分组") or "").strip()
            rel_img = (row.get("图片相对路径") or "").strip()
            img_path = dataset_dir / rel_img
            if not img_path.is_file():
                raise FileNotFoundError(f"样本 {sid} 图片不存在：{img_path}")

            box_count = int((row.get("框数") or "0").strip() or 0)
            cat_ids = _split_ids(row.get("类别ID") or "")
            primary_codes: list[str] = []
            allowed_extra: list[str] = []

            if group == "01_large_coal":
                if box_count == 0:
                    primary_codes = []
                elif box_count in (1, 2):
                    primary_codes = ["R01"]
                else:
                    primary_codes = ["R02"]
            elif group == "02_guard_plate":
                has6 = "6" in cat_ids
                has8 = "8" in cat_ids
                if has6 and has8:
                    primary_codes = ["R05"]
                elif has6:
                    primary_codes = ["R03"]
                elif has8:
                    primary_codes = ["R04"]
            elif group == "03_mine_safety_helmet":
                primary_codes = []
            elif group == "04_miner_behavior":
                if "6" in cat_ids:
                    primary_codes = ["R08"]
                    if "5" in cat_ids:
                        allowed_extra.append("R06")
                    if "7" in cat_ids:
                        allowed_extra.append("R07")
                elif "5" in cat_ids:
                    primary_codes = ["R06"]
                elif "7" in cat_ids:
                    primary_codes = ["R07"]
            else:
                raise ValueError(f"未知分组：{group} ({sid})")

            samples.append(
                {
                    "sample_id": sid,
                    "group": group,
                    "subcat": (row.get("子类别") or "").strip(),
                    "rel_img": rel_img,
                    "img_path": img_path,
                    "box_count": box_count,
                    "cat_ids": sorted(cat_ids),
                    "primary_codes": primary_codes,
                    "allowed_extra_codes": allowed_extra,
                }
            )

    pos_counts = Counter(c for s in samples for c in s["primary_codes"])
    expected_pos = {
        "R01": 2,
        "R02": 4,
        "R03": 2,
        "R04": 2,
        "R05": 1,
        "R06": 5,
        "R07": 5,
        "R08": 5,
    }
    neg_count = sum(1 for s in samples if not s["primary_codes"])
    assert len(samples) == 60, f"期望 60 条样本，实际 {len(samples)}"
    assert neg_count == 34, f"期望 34 条负例，实际 {neg_count}"
    assert dict(pos_counts) == expected_pos, f"正例分布不符：{dict(pos_counts)} != {expected_pos}"
    return samples


def select_smoke_samples(samples: list[dict]) -> list[dict]:
    chosen: list[dict] = []
    used: set[str] = set()
    for code in ALL_CODES:
        for s in samples:
            if s["primary_codes"] == [code] and s["sample_id"] not in used:
                chosen.append(s)
                used.add(s["sample_id"])
                break
    # Add 2 negative samples from distinct groups (large_coal normal + helmet/behavior normal)
    for target_group in ("01_large_coal", "03_mine_safety_helmet", "04_miner_behavior"):
        if sum(1 for x in chosen if not x["primary_codes"]) >= 2:
            break
        for s in samples:
            if not s["primary_codes"] and s["group"] == target_group and s["sample_id"] not in used:
                chosen.append(s)
                used.add(s["sample_id"])
                break
    return chosen


def expected_escalation(code: str, all_people: list[dict]) -> tuple[list[str], list[str], bool]:
    """Return (absent_roles, expected_notify_depts, expect_emergency_fallback)."""
    required_roles = app.RISKS[code]["roles"]
    on_duty = [p for p in all_people if p["duty"]]
    off_duty = [p for p in all_people if not p["duty"]]
    has_direct = False
    absent_roles: list[str] = []
    notify_depts: list[str] = []
    for role in required_roles:
        if any(app.matches_role(p, role) for p in on_duty):
            has_direct = True
        else:
            absent_roles.append(role)
            for p in off_duty:
                parent = (p.get("parent") or "").strip()
                if app.matches_role(p, role) and parent and parent not in notify_depts:
                    notify_depts.append(parent)
    return absent_roles, notify_depts, (not has_direct)


def print_dry_run_summary(samples: list[dict], roster_path: Path, day_str: str):
    all_people = app.roster_for_day(roster_path.read_bytes(), app.parse_date(day_str))
    rsum = app.roster_summary(all_people)
    pos_counts = Counter(c for s in samples for c in s["primary_codes"])
    neg_by_group = Counter(s["group"] for s in samples if not s["primary_codes"])
    multi_label = [s for s in samples if s["allowed_extra_codes"]]

    print("=== Dry-Run 数据集与值班表校验通过 ===")
    print(f"样本总数: {len(samples)}（正例 {sum(pos_counts.values())} / 负例 {sum(neg_by_group.values())}）")
    print("正例分布:", ", ".join(f"{c}={pos_counts[c]}" for c in ALL_CODES))
    print("负例分布:", ", ".join(f"{g}={n}" for g, n in sorted(neg_by_group.items())))
    if multi_label:
        print(
            "多标签容许扩展:",
            ", ".join(f"{s['sample_id']}({s['primary_codes']}+{s['allowed_extra_codes']})" for s in multi_label),
        )
    print(
        f"值班表 ({day_str}): 共 {rsum['total']} 人，在班 {rsum['on_duty']} 人，休班 {rsum['off_duty']} 人"
    )
    print(f"缺岗职责: {rsum['absent_roles']} -> 需通知上级部门: {rsum['notify_departments']}")


def is_placeholder_key(key: str | None) -> bool:
    if not key:
        return True
    return ("请替换" in key) or ("YOUR_" in key.upper())


def check_api():
    v_cfg = app.get_model_config("vision")
    d_cfg = app.get_model_config("dispatch")
    print("=== API 连通性自检 ===")
    print(f"Agent 1 (vision):   url={v_cfg['url']} | model={v_cfg['model']}")
    print(f"Agent 2 (dispatch): url={d_cfg['url']} | model={d_cfg['model']}")
    if is_placeholder_key(v_cfg["key"]) or is_placeholder_key(d_cfg["key"]):
        print("错误：检测到未填入真实 API Key（仍为占位符或为空）。请先编辑 E:\\antigravity\\mine-dispatch\\.env。")
        return 2

    # 1) Minimal Agent 2 text probe
    t0 = time.perf_counter()
    txt_raw = app.ask('只返回纯 JSON：{"ok":true,"agent":"dispatch"}', agent_role="dispatch")
    txt_dt = time.perf_counter() - t0
    txt_obj = app.extract_json(txt_raw)
    print(f"[Agent 2] OK ({txt_dt:.2f}s) -> {txt_obj}")

    # 2) Minimal Agent 1 image probe
    buf = io.BytesIO()
    Image.new("RGB", (64, 64), (40, 60, 80)).save(buf, "JPEG")
    uri = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    t1 = time.perf_counter()
    vis_raw = app.ask('只返回纯 JSON：{"ok":true,"agent":"vision"}', image=uri, agent_role="vision")
    vis_dt = time.perf_counter() - t1
    vis_obj = app.extract_json(vis_raw)
    print(f"[Agent 1] OK ({vis_dt:.2f}s) -> {vis_obj}")
    return 0


def run_emergency_suite(all_people: list[dict]) -> dict:
    """Run 4 live Agent 2 absent-role / emergency fallback scenarios against official roster."""
    cases = [
        {
            "name": "TA场景-一线人员全休班",
            "risk": {"code": "R06", "name": "矿工倚靠（按一线人员处理）", "required_roles": ["一线人员"]},
            "people": all_people,
            "expect_emergency": True,
            "expect_ids": {"EMP011", "EMP012"},
            "expect_notify": {"生产部"},
        },
        {
            "name": "R03-支护维护全休班",
            "risk": {"code": "R03", "name": app.RISKS["R03"]["name"], "required_roles": ["支护维护"]},
            "people": [dict(p, duty=False) if "支护维护" in p["job"] else p for p in all_people],
            "expect_emergency": True,
            "expect_ids": {"EMP011", "EMP012"},
            "expect_notify": {"生产技术部"},
        },
        {
            "name": "R06-安全管理全休班",
            "risk": {"code": "R06", "name": app.RISKS["R06"]["name"], "required_roles": ["安全管理"]},
            "people": [dict(p, duty=False) if "安全管理" in p["job"] else p for p in all_people],
            "expect_emergency": True,
            "expect_ids": {"EMP011", "EMP012"},
            "expect_notify": {"安全监察部"},
        },
        {
            "name": "R08-安全管理与班组长均休班",
            "risk": {"code": "R08", "name": app.RISKS["R08"]["name"], "required_roles": ["安全管理", "班组长"]},
            "people": [dict(p, duty=False) if "安全管理" in p["job"] else p for p in all_people],
            "expect_emergency": True,
            "expect_ids": {"EMP011", "EMP012"},
            "expect_notify": {"安全监察部", "生产部"},
        },
    ]

    results = []
    a2_calls = 0
    a2_valid = 0
    passed = 0
    for tc in cases:
        order = app.route(tc["risk"], tc["people"], demo=False)
        attempts = order.get("attempts") or []
        a2_calls += len(attempts)
        if order.get("model") is not None:
            a2_valid += 1
        pid = (order.get("person") or {}).get("id")
        notify_set = set(order.get("notify_departments") or [])
        ok = (
            order["is_emergency_fallback"] == tc["expect_emergency"]
            and pid in tc["expect_ids"]
            and tc["expect_notify"].issubset(notify_set)
            and bool(order["duty_status"])
        )
        if ok:
            passed += 1
        results.append(
            {
                "name": tc["name"],
                "passed": ok,
                "assigned_id": pid,
                "is_emergency_fallback": order["is_emergency_fallback"],
                "notify_departments": order["notify_departments"],
                "a2_json_ok": order.get("model") is not None,
                "a2_attempts": len(attempts),
            }
        )
    return {
        "total": len(cases),
        "passed": passed,
        "accuracy": passed / len(cases) if cases else 0.0,
        "a2_calls": a2_calls,
        "a2_valid": a2_valid,
        "cases": results,
    }


def evaluate_live(args, samples: list[dict]) -> int:
    r_cfg = app.get_model_config("router")
    v_cfg = app.get_model_config("vision")
    d_cfg = app.get_model_config("dispatch")
    if is_placeholder_key(r_cfg["key"]) or is_placeholder_key(v_cfg["key"]) or is_placeholder_key(d_cfg["key"]):
        print("错误：检测到未填入真实 API Key（仍为占位符或为空）。请先编辑 E:\\antigravity\\mine-dispatch\\.env。")
        return 2

    roster_bytes = Path(args.roster).read_bytes()
    all_people = app.roster_for_day(roster_bytes, app.parse_date(args.day))
    client = app.app.test_client()

    a1_calls = 0
    a1_valid_calls = 0
    a1_cache_hits = 0
    a1_sample_ok = 0

    a2_calls = 0
    a2_valid_calls = 0
    a2_orders_total = 0
    a2_orders_ok = 0

    exact_matches = 0
    tp = fp = fn = tn = 0
    per_class_total: Counter = Counter()
    per_class_hit: Counter = Counter()

    pos_samples_total = 0
    pos_dispatch_ok = 0
    role_consistent_ok = 0
    uncertain_ids: list[str] = []

    records: list[dict] = []
    misclassified: list[dict] = []

    print(
        f"开始评测 {len(samples)} 张样本 | R={r_cfg['model']} | A1={v_cfg['model']} | A2={d_cfg['model']} "
        f"| prompt={app.PROMPT_VERSION} | enhance={args.enhance} | use_cache={args.use_cache}"
    )

    t_start = time.perf_counter()
    for idx, s in enumerate(samples, 1):
        img_bytes = s["img_path"].read_bytes()
        resp = client.post(
            "/scan",
            headers={"X-Mine": "1"},
            data={
                "mode": "live",
                "code": ALL_CODES,
                "day": args.day,
                "enhance": str(args.enhance),
                "use_cache": str(args.use_cache),
                "csv": (io.BytesIO(roster_bytes), Path(args.roster).name),
                "image": (io.BytesIO(img_bytes), s["img_path"].name),
            },
        )
        if resp.status_code != 200:
            records.append(
                {"sample_id": s["sample_id"], "http_status": resp.status_code, "error": resp.get_data(as_text=True)}
            )
            misclassified.append(
                {"sample_id": s["sample_id"], "expected": s["primary_codes"], "predicted": None, "reason": resp.get_data(as_text=True)}
            )
            print(f"[{idx:02d}/{len(samples)}] {s['sample_id']} HTTP {resp.status_code}")
            continue

        body = resp.json
        cache_hit = bool(body.get("cache_hit"))
        agent1 = body.get("agent1")
        attempts1 = body.get("attempts") or []
        orders = body.get("agent2") or []

        if cache_hit:
            a1_cache_hits += 1
        else:
            a1_stats = body.get("agent1_stats")
            if a1_stats and a1_stats.get("total_calls", 0) > 0:
                a1_calls += int(a1_stats["total_calls"])
                a1_valid_calls += int(a1_stats["valid_calls"])
            else:
                a1_calls += len(attempts1)
                if agent1 is not None:
                    a1_valid_calls += 1
        if agent1 is not None:
            a1_sample_ok += 1
            if agent1.get("uncertain"):
                uncertain_ids.append(s["sample_id"])

        for o in orders:
            o_attempts = o.get("attempts") or []
            a2_calls += len(o_attempts)
            if o.get("model") is not None:
                a2_valid_calls += 1
            a2_orders_total += 1
            ocode = o["risk"]["code"]
            operson = o.get("person")
            _, exp_notify, exp_fb = expected_escalation(ocode, all_people)
            o_ok = bool(operson) and bool(o.get("duty_status"))
            if o_ok:
                if exp_fb:
                    o_ok = bool(o["is_emergency_fallback"]) and app.is_emergency(operson)
                else:
                    o_ok = any(app.matches_role(operson, role) for role in app.RISKS[ocode]["roles"])
            if o_ok:
                o_ok = set(exp_notify).issubset(set(o.get("notify_departments") or []))
            if o_ok:
                a2_orders_ok += 1

        pred_codes = [o["risk"]["code"] for o in orders]
        pred_set = set(pred_codes)
        exp_primary = set(s["primary_codes"])
        allowed_set = exp_primary | set(s["allowed_extra_codes"])

        is_exact = exp_primary.issubset(pred_set) and pred_set.issubset(allowed_set)
        if is_exact:
            exact_matches += 1

        is_gt_pos = bool(exp_primary)
        is_pred_pos = bool(pred_set)
        if is_gt_pos and is_pred_pos:
            tp += 1
        elif not is_gt_pos and is_pred_pos:
            fp += 1
        elif is_gt_pos and not is_pred_pos:
            fn += 1
        else:
            tn += 1

        dispatch_ok = None
        if is_gt_pos:
            pos_samples_total += 1
            for c in s["primary_codes"]:
                per_class_total[c] += 1
                if c in pred_set:
                    per_class_hit[c] += 1

            orders_by_code = {o["risk"]["code"]: o for o in orders}
            all_ok = True
            for c in s["primary_codes"]:
                o = orders_by_code.get(c)
                if not o or not o.get("person") or not o.get("duty_status"):
                    all_ok = False
                    break
                _, exp_notify, exp_fb = expected_escalation(c, all_people)
                person = o["person"]
                if exp_fb:
                    if not o["is_emergency_fallback"] or not app.is_emergency(person):
                        all_ok = False
                        break
                else:
                    if not any(app.matches_role(person, role) for role in app.RISKS[c]["roles"]):
                        all_ok = False
                        break
                if not set(exp_notify).issubset(set(o.get("notify_departments") or [])):
                    all_ok = False
                    break
            dispatch_ok = all_ok
            if all_ok:
                pos_dispatch_ok += 1

            # Role-consistent E2E check: even if fine-grained code differs (e.g. R01 vs R02),
            # count as correct if an assigned on-duty employee matches GT role & notify depts.
            rc_ok = True
            for c in s["primary_codes"]:
                _, exp_notify, exp_fb = expected_escalation(c, all_people)
                matched_order = False
                for o in orders:
                    person = o.get("person")
                    if not person or not o.get("duty_status"):
                        continue
                    role_ok = (
                        (bool(o["is_emergency_fallback"]) and app.is_emergency(person))
                        if exp_fb
                        else any(app.matches_role(person, role) for role in app.RISKS[c]["roles"])
                    )
                    if role_ok and set(exp_notify).issubset(set(o.get("notify_departments") or [])):
                        matched_order = True
                        break
                if not matched_order:
                    rc_ok = False
                    break
            if rc_ok:
                role_consistent_ok += 1

        if not is_exact or (dispatch_ok is False):
            ev_summary = "; ".join(f"{o['risk']['code']}:{o['risk']['evidence']}" for o in orders)
            misclassified.append(
                {
                    "sample_id": s["sample_id"],
                    "file": s["rel_img"],
                    "expected": s["primary_codes"],
                    "allowed_extra": s["allowed_extra_codes"],
                    "predicted": pred_codes,
                    "dispatch_ok": dispatch_ok,
                    "uncertain": bool(agent1.get("uncertain")) if agent1 else None,
                    "evidence": ev_summary[:200],
                }
            )

        tag = "OK" if is_exact else "DIFF"
        cache_tag = " [CACHE]" if cache_hit else ""
        print(
            f"[{idx:02d}/{len(samples)}] {s['sample_id']} exp={s['primary_codes']} pred={pred_codes} "
            f"-> {tag}{cache_tag}"
        )

        records.append(
            {
                "sample_id": s["sample_id"],
                "rel_img": s["rel_img"],
                "expected": s["primary_codes"],
                "allowed_extra": s["allowed_extra_codes"],
                "predicted": pred_codes,
                "exact_match": is_exact,
                "dispatch_ok": dispatch_ok,
                "cache_hit": cache_hit,
                "a1_attempts": len(attempts1),
                "a1_ok": agent1 is not None,
                "uncertain": bool(agent1.get("uncertain")) if agent1 else None,
                "scene_type": agent1.get("scene_type") if agent1 else None,
                "scene_route": agent1.get("scene_route") if agent1 else None,
                "has_conveyor_coal": agent1.get("has_conveyor_coal") if agent1 else None,
                "has_guard_plates": agent1.get("has_guard_plates") if agent1 else None,
                "miner_count": agent1.get("miner_count") if agent1 else None,
                "visual_observations": agent1.get("visual_observations") if agent1 else None,
                "arbitration_notes": agent1.get("arbitration_notes") if agent1 else None,
                "orders": [
                    {
                        "code": o["risk"]["code"],
                        "person_id": (o.get("person") or {}).get("id"),
                        "duty_status": o.get("duty_status"),
                        "is_emergency_fallback": o.get("is_emergency_fallback"),
                        "notify_departments": o.get("notify_departments"),
                        "a2_ok": o.get("model") is not None,
                        "a2_attempts": len(o.get("attempts") or []),
                    }
                    for o in orders
                ],
            }
        )

    emergency_res = None
    if args.emergency_test:
        print("运行应急兜底专项评测（Agent 2 真实调用，4 场景）...")
        emergency_res = run_emergency_suite(all_people)
        a2_calls += emergency_res["a2_calls"]
        a2_valid_calls += emergency_res["a2_valid"]

    elapsed = time.perf_counter() - t_start
    total_calls = a1_calls + a2_calls
    total_valid = a1_valid_calls + a2_valid_calls
    a1_rate = (a1_valid_calls / a1_calls) if a1_calls else None
    a2_rate = (a2_valid_calls / a2_calls) if a2_calls else None
    dual_rate = (total_valid / total_calls) if total_calls else None

    prec = tp / (tp + fp) if (tp + fp) else 0.0
    rec = tp / (tp + fn) if (tp + fn) else 0.0
    f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0
    spec = tn / (tn + fp) if (tn + fp) else 0.0
    exact_rate = exact_matches / len(samples) if samples else 0.0
    pos_dispatch_rate = pos_dispatch_ok / pos_samples_total if pos_samples_total else 0.0

    comb_disp_num = pos_dispatch_ok + (emergency_res["passed"] if emergency_res else 0)
    comb_disp_den = pos_samples_total + (emergency_res["total"] if emergency_res else 0)
    comb_disp_rate = comb_disp_num / comb_disp_den if comb_disp_den else 0.0

    a2_standalone_num = a2_orders_ok + (emergency_res["passed"] if emergency_res else 0)
    a2_standalone_den = a2_orders_total + (emergency_res["total"] if emergency_res else 0)
    a2_standalone_rate = a2_standalone_num / a2_standalone_den if a2_standalone_den else 0.0

    summary = {
        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
        "router_model": r_cfg["model"],
        "vision_model": v_cfg["model"],
        "dispatch_model": d_cfg["model"],
        "prompt_version": app.PROMPT_VERSION,
        "enhance": bool(args.enhance),
        "use_cache": bool(args.use_cache),
        "samples_total": len(samples),
        "elapsed_sec": round(elapsed, 2),
        "kpi1_json_parse": {
            "a1_valid_calls": a1_valid_calls,
            "a1_live_calls": a1_calls,
            "a1_cache_hits": a1_cache_hits,
            "a1_call_rate": a1_rate,
            "a1_sample_ok_rate": a1_sample_ok / len(samples) if samples else 0.0,
            "a2_valid_calls": a2_valid_calls,
            "a2_live_calls": a2_calls,
            "a2_call_rate": a2_rate,
            "combined_call_rate": dual_rate,
        },
        "vision_metrics": {
            "exact_match": exact_matches,
            "exact_match_rate": exact_rate,
            "tp": tp,
            "fp": fp,
            "fn": fn,
            "tn": tn,
            "precision": prec,
            "recall": rec,
            "f1": f1,
            "specificity": spec,
            "per_class_recall": {
                c: {
                    "hit": per_class_hit[c],
                    "total": per_class_total[c],
                    "rate": (per_class_hit[c] / per_class_total[c]) if per_class_total[c] else None,
                }
                for c in ALL_CODES
            },
        },
        "kpi2_dispatch": {
            "a2_standalone_ok": a2_standalone_num,
            "a2_standalone_total": a2_standalone_den,
            "a2_standalone_rate": a2_standalone_rate,
            "role_consistent_ok": role_consistent_ok,
            "role_consistent_total": pos_samples_total,
            "role_consistent_rate": role_consistent_ok / pos_samples_total if pos_samples_total else 0.0,
            "positive_ok": pos_dispatch_ok,
            "positive_total": pos_samples_total,
            "positive_rate": pos_dispatch_rate,
            "emergency_suite": emergency_res,
            "combined_ok": comb_disp_num,
            "combined_total": comb_disp_den,
            "combined_rate": comb_disp_rate,
        },
        "uncertain_count": len(uncertain_ids),
        "uncertain_ids": uncertain_ids,
    }

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(
            {"summary": summary, "misclassified": misclassified, "records": records},
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )

    def _pct(val):
        return "N/A(全部命中缓存)" if val is None else f"{val * 100:.1f}%"

    print("\n================ 评测汇总 ================")
    print(f"耗时: {elapsed:.1f}s | 缓存命中: {a1_cache_hits}/{len(samples)} | 报告: {out_path}")
    print(f"KPI 1 - Agent 1 JSON 调用解析率: {_pct(a1_rate)} ({a1_valid_calls}/{a1_calls}) | 样本成功率: {a1_sample_ok}/{len(samples)}")
    print(f"KPI 1 - Agent 2 JSON 调用解析率: {_pct(a2_rate)} ({a2_valid_calls}/{a2_calls})")
    print(f"KPI 1 - 双 Agent 合计调用解析率: {_pct(dual_rate)} (考核线 >= 85%)")
    print(f"视觉识别 - 精确匹配: {exact_matches}/{len(samples)} ({exact_rate*100:.1f}%) | 二分类 P={prec*100:.1f}% R={rec*100:.1f}% F1={f1*100:.1f}% | 负例特异度={spec*100:.1f}%")
    print("逐类召回:", ", ".join(f"{c}:{per_class_hit[c]}/{per_class_total[c]}" for c in ALL_CODES))
    print(f"KPI 2 - Agent 2 独立派单准确率:     {a2_standalone_num}/{a2_standalone_den} ({a2_standalone_rate*100:.1f}%)")
    rc_rate = role_consistent_ok / pos_samples_total if pos_samples_total else 0.0
    print(f"KPI 2 - 端到端同职责一致派单准确率: {role_consistent_ok}/{pos_samples_total} ({rc_rate*100:.1f}%)")
    print(f"KPI 2 - 端到端严格编码派单准确率:   {pos_dispatch_ok}/{pos_samples_total} ({pos_dispatch_rate*100:.1f}%)")
    if emergency_res:
        print(f"KPI 2 - 应急兜底专项准确率:         {emergency_res['passed']}/{emergency_res['total']} ({emergency_res['accuracy']*100:.1f}%)")
    print(f"KPI 2 - 综合派单准确率(严格):       {comb_disp_num}/{comb_disp_den} ({comb_disp_rate*100:.1f}%) (考核线 >= 80%)")
    print(f"存疑标记 (uncertain=true):          {len(uncertain_ids)}/{len(samples)}" + (f" {uncertain_ids}" if uncertain_ids else ""))
    if misclassified:
        print(f"\n异常/错判样本 ({len(misclassified)} 条):")
        for m in misclassified[:20]:
            print(f"  - {m['sample_id']}: exp={m['expected']} pred={m['predicted']} {m.get('evidence','')}")
    return 0


def main():
    parser = argparse.ArgumentParser(description="DsLMF+ 60 样本双 Agent 自动化评测")
    parser.add_argument(
        "--dataset",
        default=os.getenv("MINE_DATASET_DIR")
        or str(Path(__file__).resolve().parent.parent / "mine" / "DsLMF_subset_55"),
    )
    parser.add_argument(
        "--roster",
        default=os.getenv("MINE_ROSTER_CSV")
        or str(Path(__file__).resolve().parent.parent / "mine" / "值班表.csv"),
    )
    parser.add_argument("--day", default="2026-12-20")
    parser.add_argument("--smoke", action="store_true", help="仅跑 10 张代表样本（R01-R08 各 1 + 2 负例）")
    parser.add_argument("--limit", type=int, default=0, help="限制最大评测张数")
    parser.add_argument("--dry-run", action="store_true", help="仅校验 manifest 与值班表，不调用 API")
    parser.add_argument("--check-api", action="store_true", help="仅检测 API Key 与双模型连通性")
    parser.add_argument("--enhance", type=int, choices=[0, 1], default=1)
    parser.add_argument("--use-cache", type=int, choices=[0, 1], default=1)
    parser.add_argument("--emergency-test", action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument("--out", default=r"logs\benchmark_latest.json")
    args = parser.parse_args()

    if args.check_api:
        sys.exit(check_api())

    samples = load_manifest_gt(Path(args.dataset))
    if args.dry_run:
        print_dry_run_summary(samples, Path(args.roster), args.day)
        return

    if args.smoke:
        samples = select_smoke_samples(samples)
    if args.limit and args.limit > 0:
        samples = samples[: args.limit]

    sys.exit(evaluate_live(args, samples))


if __name__ == "__main__":
    main()
