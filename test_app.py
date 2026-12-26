import io
import json
import os
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

import numpy as np
from PIL import Image

import app

REAL_ROSTER = Path(
    os.getenv("MINE_ROSTER_CSV")
    or (Path(__file__).resolve().parent.parent / "mine" / "值班表.csv")
)


class TestMineDispatch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        app.app.config["DB"] = os.path.join(tmp.name, "test.sqlite")
        self.client = app.app.test_client()
        self.sample_csv = (
            ",".join(app.FIELDS)
            + "\n2026/12/20,EMP001,张伟,安全管理,一采区安全组,安全监察部,是"
            + "\n2026/12/20,EMP004,李强,机电维修,综采机电一队,机电运输部,是"
            + "\n2026/12/20,EMP007,陈杰,支护维护,支架维修一班,生产技术部,是"
            + "\n2026/12/20,EMP009,杨磊,一线人员,一班班组长,生产部,否"
            + "\n2026/12/20,EMP010,周敏,一线人员,二班班组长,生产部,否"
            + "\n2026/12/20,EMP011,赵刚,应急值班,全矿区应急组,调度指挥中心,是"
            + "\n2026/12/20,EMP012,孙涛,应急值班,矿井救援备勤组,调度指挥中心,是"
        )

    def _make_img(self, size=(120, 80), color=(120, 120, 120), solid=False):
        w, h = size
        if solid:
            arr = np.full((h, w, 3), color, dtype=np.uint8)
        else:
            # Deterministic non-flat test texture so the blank-frame gate does not trigger.
            xs = np.linspace(-25, 25, w, dtype=np.float32)[None, :]
            ys = np.linspace(-15, 15, h, dtype=np.float32)[:, None]
            base = np.array(color, dtype=np.float32)[None, None, :]
            arr = np.clip(base + xs[:, :, None] + ys[:, :, None], 0, 255).astype(np.uint8)
        b = io.BytesIO()
        Image.fromarray(arr, mode="RGB").save(b, "PNG")
        b.seek(0)
        return b

    def _scan(self, mode="demo", codes=("R01", "R08"), filename="R01_R08.png",
              csv_bytes=None, day="2026-12-20", color=(120, 120, 120),
              enhance="1", use_cache="1"):
        csv_data = csv_bytes if csv_bytes is not None else self.sample_csv.encode("gbk")
        with patch.dict(os.environ, {"MINE_API_KEY": "test-key"}, clear=False):
            return self.client.post(
                "/scan",
                headers={"X-Mine": "1"},
                data={
                    "mode": mode,
                    "code": list(codes),
                    "day": day,
                    "enhance": enhance,
                    "use_cache": use_cache,
                    "csv": (io.BytesIO(csv_data), "test.csv"),
                    "image": (self._make_img(color=color), filename),
                },
            )

    def test_01_demo_and_official_config(self):
        cfg = self.client.get("/config").json
        self.assertEqual(len(cfg["risks"]), 8)
        self.assertEqual(cfg["risks"]["R01"]["name"], "有大块煤（中风险）")
        self.assertIn("一线人员", cfg["risks"]["R01"]["roles"])
        self.assertIn("班组长", cfg["risks"]["R08"]["roles"])

        res = self._scan(mode="demo", codes=("R01", "R03", "R08"), filename="R01_R03_R08.png")
        self.assertEqual(res.status_code, 200)
        orders = res.json["agent2"]
        self.assertEqual([a["risk"]["code"] for a in orders], ["R01", "R03", "R08"])
        self.assertEqual(orders[0]["person"]["id"], "EMP004")  # 机电维修 on-duty
        self.assertEqual(orders[0]["notify_departments"], ["生产部"])  # 一线人员 off-duty
        self.assertEqual(orders[1]["person"]["id"], "EMP007")  # 支护维护 on-duty
        self.assertEqual(orders[2]["person"]["id"], "EMP001")  # 安全管理 on-duty
        self.assertEqual(orders[2]["notify_departments"], ["生产部"])  # 班组长 off-duty
        # Demo does not write to orders SQLite
        self.assertEqual(self.client.get("/orders").json, [])

    def test_02_real_roster_csv_and_preview(self):
        if not REAL_ROSTER.is_file():
            self.skipTest("Real roster CSV not present")
        raw = REAL_ROSTER.read_bytes()
        people = app.roster_for_day(raw, date(2026, 12, 20))
        self.assertEqual(len(people), 12)
        self.assertEqual(sum(1 for p in people if p["duty"]), 7)
        res = self.client.post(
            "/roster/preview",
            headers={"X-Mine": "1"},
            data={"csv": (io.BytesIO(raw), "值班表.csv")},
        )
        self.assertEqual(res.status_code, 200)
        info = res.json
        self.assertEqual(info["default_day"], "2026-12-20")
        s = info["summary"]["2026-12-20"]
        self.assertEqual(s["total"], 12)
        self.assertEqual(s["on_duty"], 7)
        self.assertIn("一线人员", s["absent_roles"])
        self.assertIn("班组长", s["absent_roles"])
        self.assertIn("生产部", s["notify_departments"])

    def test_03_absent_role_emergency_fallback(self):
        all_people = app.roster_for_day(self.sample_csv.encode("utf-8"), date(2026, 12, 20))
        order = app.route(
            {"code": "R06", "name": "矿工倚靠（按一线人员处理）", "required_roles": ["一线人员"]},
            all_people,
            demo=True,
        )
        self.assertTrue(order["is_emergency_fallback"])
        self.assertEqual(order["person"]["id"], "EMP011")
        self.assertTrue(order["duty_status"])
        self.assertEqual(order["absent_roles"], ["一线人员"])
        self.assertEqual(order["notify_departments"], ["生产部"])

    def test_04_r08_team_leader_department_match_and_escalation(self):
        all_people = app.roster_for_day(self.sample_csv.encode("utf-8"), date(2026, 12, 20))
        order = app.route({"code": "R08"}, all_people, demo=True)
        self.assertEqual(order["person"]["id"], "EMP001")
        self.assertFalse(order["is_emergency_fallback"])
        self.assertEqual(order["absent_roles"], ["班组长"])
        self.assertEqual(order["notify_departments"], ["生产部"])

        # If 安全管理 is also off-duty, must escalate to emergency with 生产部 + 安全监察部
        modified = [dict(p, duty=False) if "安全管理" in p["job"] else p for p in all_people]
        order2 = app.route({"code": "R08"}, modified, demo=True)
        self.assertTrue(order2["is_emergency_fallback"])
        self.assertEqual(order2["person"]["id"], "EMP011")
        self.assertIn("安全监察部", order2["notify_departments"])
        self.assertIn("生产部", order2["notify_departments"])

    def test_05_duplicate_employee_id_rejected(self):
        bad_csv = self.sample_csv.replace("EMP004", "EMP001").encode("utf-8")
        res = self._scan(csv_bytes=bad_csv)
        self.assertEqual(res.status_code, 400)

    def test_06_extract_json_think_fence_and_retry(self):
        router_ok = json.dumps(
            {
                "primary_scene": "large_coal",
                "visible_elements": {"conveyor_belt": True, "guard_plates": False, "miners": 0},
                "brief": "刮板输送机煤流画面",
            }
        )
        noisy = (
            "<think>先看看大块煤数量，有2块。</think>\n"
            "分析完成如下：\n```json\n"
            '{"visual_observations":"中段2块","risks":[{"code":"R01","evidence":"2块大煤"}],"uncertain":false,"summary":"大块煤中风险"}\n'
            "```\n仅供参考。"
        )
        parsed = app.extract_json(noisy)
        self.assertEqual(parsed["risks"][0]["code"], "R01")

        # Two-stage retry recovery: router OK (1), inspector bad then valid with <think> (2), dispatch OK (1)
        dispatch_resp = json.dumps(
            {
                "id": "EMP004",
                "matched_role": "机电维修",
                "is_emergency_fallback": False,
                "notify_departments": ["生产部"],
                "reason": "机电维修在岗",
            }
        )
        with patch.object(app, "ask", side_effect=[router_ok, "not json at all", noisy, dispatch_resp]):
            res = self._scan(mode="live", codes=("R01",), filename="coal.png")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(len(res.json["attempts"]), 3)
            self.assertEqual(res.json["agent1_stats"]["valid_calls"], 2)
            self.assertEqual(res.json["agent1_stats"]["total_calls"], 3)
            self.assertEqual(res.json["agent2"][0]["person"]["id"], "EMP004")
            self.assertEqual(res.json["agent2"][0]["notify_departments"], ["生产部"])
            self.assertEqual(len(self.client.get("/orders").json), 1)

    def test_07_mutual_exclusion_arbitration(self):
        v1 = {"risks": [{"code": "R01", "evidence": "1块"}, {"code": "R02", "evidence": "4块"}], "uncertain": False}
        out1 = app.arbitrate_vision(v1, ["R01", "R02"])
        self.assertEqual([r["code"] for r in out1["risks"]], ["R02"])
        self.assertTrue(out1["arbitration_notes"])

        v2 = {"risks": [{"code": "R03", "evidence": "一般异常"}, {"code": "R04", "evidence": "90度异常"}], "uncertain": False}
        out2 = app.arbitrate_vision(v2, ["R03", "R04", "R05"])
        self.assertEqual([r["code"] for r in out2["risks"]], ["R05"])
        self.assertTrue(out2["arbitration_notes"])

    def test_08_vision_cache_hit_and_bypass(self):
        router_ok = json.dumps(
            {
                "primary_scene": "large_coal",
                "visible_elements": {"conveyor_belt": True, "guard_plates": False, "miners": 0},
                "brief": "正常煤流",
            }
        )
        v_ok = json.dumps({"visual_observations": "无大块煤", "risks": [], "uncertain": False, "summary": "正常"})
        with patch.object(app, "ask", side_effect=[router_ok, v_ok, router_ok, v_ok]) as mock_ask:
            r1 = self._scan(mode="live", codes=("R01",), use_cache="1")
            self.assertFalse(r1.json["cache_hit"])
            self.assertEqual(mock_ask.call_count, 2)

            r2 = self._scan(mode="live", codes=("R01",), use_cache="1")
            self.assertTrue(r2.json["cache_hit"])
            self.assertEqual(mock_ask.call_count, 2)

            r3 = self._scan(mode="live", codes=("R01",), use_cache="0")
            self.assertFalse(r3.json["cache_hit"])
            self.assertEqual(mock_ask.call_count, 4)

    def test_09_low_light_preprocessing(self):
        # 1) Oversized dark/glare textured image -> LAB CLAHE + 28x28 align + token savings
        arr = np.full((1944, 2592, 3), 30, dtype=np.uint8)
        arr[:300, :300] = 250  # simulate localized mine-lamp glare
        arr[600:1200, 600:1400] = 85  # structural contrast
        b = io.BytesIO()
        Image.fromarray(arr, mode="RGB").save(b, "JPEG", quality=85)
        raw_bytes = b.getvalue()

        _, _, meta_on = app.preprocess_image(raw_bytes, enhance=True, max_edge=1008)
        _, _, meta_off = app.preprocess_image(raw_bytes, enhance=False, max_edge=1008)
        self.assertTrue(meta_on["enhanced"])
        self.assertFalse(meta_off["enhanced"])
        self.assertFalse(meta_on["skip_vision"])
        self.assertEqual(meta_on["proc_size"], [1008, 756])
        self.assertEqual(meta_on["proc_size"][0] % 28, 0)
        self.assertEqual(meta_on["proc_size"][1] % 28, 0)
        self.assertGreater(meta_on["token_saved_pct"], 70.0)

        # 2) Solid black/blank corrupted frame -> skip_vision=True and bypass Agent 1 API
        blank_bytes = self._make_img(size=(200, 100), color=(0, 0, 0), solid=True).getvalue()
        _, _, meta_blank = app.preprocess_image(blank_bytes, enhance=True)
        self.assertTrue(meta_blank["skip_vision"])

        with patch.object(app, "ask") as mock_ask, patch.dict(os.environ, {"MINE_API_KEY": "test-key"}, clear=False):
            res = self.client.post(
                "/scan",
                headers={"X-Mine": "1"},
                data={
                    "mode": "live",
                    "code": ["R01"],
                    "day": "2026-12-20",
                    "csv": (io.BytesIO(self.sample_csv.encode("utf-8")), "test.csv"),
                    "image": (io.BytesIO(blank_bytes), "blank.png"),
                },
            )
            self.assertEqual(res.status_code, 200)
            self.assertTrue(res.json["vision_skipped"])
            self.assertTrue(res.json["agent1"]["uncertain"])
            self.assertEqual(res.json["agent2"], [])
            mock_ask.assert_not_called()

    def test_10_zero_risk_skips_agent2(self):
        router_ok = json.dumps(
            {
                "primary_scene": "large_coal",
                "visible_elements": {"conveyor_belt": True, "guard_plates": False, "miners": 0},
                "brief": "正常煤流",
            }
        )
        with patch.object(app, "ask", side_effect=[router_ok, '{"risks":[],"uncertain":false}']) as mock_ask:
            res = self._scan(mode="live", codes=("R01", "R06"))
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json["agent2"], [])
            # Step 1A router + Step 1B inspector only; Agent 2 skipped
            self.assertEqual(mock_ask.call_count, 2)

    def test_11_scene_consistency_arbitration(self):
        v = {
            "has_conveyor_coal": False,
            "has_guard_plates": False,
            "miner_count": 0,
            "risks": [
                {"code": "R02", "evidence": "误报碎煤"},
                {"code": "R03", "evidence": "误报立柱"},
                {"code": "R06", "evidence": "无人误报"},
            ],
            "uncertain": False,
        }
        out = app.arbitrate_vision(v, ["R01", "R02", "R03", "R04", "R05", "R06", "R07", "R08"])
        self.assertEqual(out["risks"], [])
        self.assertEqual(len(out["arbitration_notes"]), 3)


    def test_12_two_stage_scene_routing_and_skip(self):
        # (a) guard_plate scene restricts scope to R03-R05 (cannot emit R02)
        gp_router = json.dumps(
            {
                "primary_scene": "guard_plate",
                "visible_elements": {"conveyor_belt": False, "guard_plates": True, "miners": 0},
                "brief": "护帮板特写",
            }
        )
        bad_domain = json.dumps({"risks": [{"code": "R02", "evidence": "跨域误报"}], "uncertain": False})
        good_gp = json.dumps({"risks": [{"code": "R04", "evidence": "90度悬垂异常"}], "uncertain": False})
        with patch.object(app, "ask", side_effect=[gp_router, bad_domain, good_gp]) as mock_ask:
            vis, logs, stats = app.run_vision_pipeline("data:image/jpeg;base64,AA==", list(app.RISKS.keys()))
            self.assertEqual([r["code"] for r in vis["risks"]], ["R04"])
            self.assertEqual(vis["scene_route"]["scoped_codes"], ["R03", "R04", "R05"])
            self.assertEqual(stats["valid_calls"], 2)
            self.assertEqual(stats["total_calls"], 3)
            self.assertEqual(mock_ask.call_count, 3)

        # (b) user checks only R06-R08 while scene is large_coal -> Step 1B skipped completely
        lc_router = json.dumps(
            {
                "primary_scene": "large_coal",
                "visible_elements": {"conveyor_belt": True, "guard_plates": False, "miners": 0},
                "brief": "纯煤流画面",
            }
        )
        with patch.object(app, "ask", side_effect=[lc_router]) as mock_ask:
            res = self._scan(mode="live", codes=("R06", "R07", "R08"), filename="coal_only.png", use_cache="0")
            self.assertEqual(res.status_code, 200)
            self.assertEqual(res.json["agent1"]["risks"], [])
            self.assertEqual(res.json["agent1_stats"]["inspector_attempts"], 0)
            self.assertEqual(res.json["agent2"], [])
            mock_ask.assert_called_once()

    def test_13_static_ui_and_fallback_demo(self):
        for route_path in ("/", "/style.css", "/main.js", "/data.html"):
            r = self.client.get(route_path)
            self.assertEqual(r.status_code, 200, f"{route_path} returned {r.status_code}")

        res = self._scan(mode="demo", codes=tuple(app.RISKS.keys()), filename="FALLBACK.png")
        self.assertEqual(res.status_code, 200)
        orders = res.json["agent2"]
        self.assertEqual(len(orders), 1)
        self.assertEqual(orders[0]["person"]["id"], "EMP011")
        self.assertTrue(orders[0]["is_emergency_fallback"])
        self.assertEqual(orders[0]["notify_departments"], ["生产部"])

    def test_14_staff_exhaustion_cascade_and_standby_recall(self):
        def scan_r03(busy):
            with patch.dict(os.environ, {"MINE_API_KEY": "test-key"}, clear=False):
                return self.client.post(
                    "/scan",
                    headers={"X-Mine": "1"},
                    data={
                        "mode": "demo",
                        "code": ["R03"],
                        "day": "2026-12-20",
                        "busy_id": list(busy),
                        "csv": (
                            io.BytesIO(
                                (
                                    self.sample_csv
                                    + "\n2026/12/20,EMP008,吴军,支护维护,支架维修二班,生产技术部,否"
                                ).encode("utf-8")
                            ),
                            "test.csv",
                        ),
                        "image": (self._make_img(), "R03.png"),
                    },
                )

        # 1) First R03 -> specialist EMP007 (陈杰)
        o1 = scan_r03([]).json["agent2"][0]
        self.assertEqual(o1["person"]["id"], "EMP007")
        self.assertFalse(o1["is_emergency_fallback"])
        self.assertFalse(o1["all_staff_busy"])

        # 2) Specialist busy -> free emergency EMP011 (赵刚) + notify 生产技术部
        o2 = scan_r03(["EMP007"]).json["agent2"][0]
        self.assertEqual(o2["person"]["id"], "EMP011")
        self.assertTrue(o2["is_emergency_fallback"])
        self.assertEqual(o2["dispatch_type"], "专责满载·应急兜底")
        self.assertEqual(o2["notify_departments"], ["生产技术部"])

        # 3) Second emergency EMP012 (孙涛)
        o3 = scan_r03(["EMP007", "EMP011"]).json["agent2"][0]
        self.assertEqual(o3["person"]["id"], "EMP012")
        self.assertTrue(o3["is_emergency_fallback"])

        # 4) Specialist + all emergency busy -> escalate + notify 调度指挥中心 + standby recall EMP008
        o4 = scan_r03(["EMP007", "EMP011", "EMP012"]).json["agent2"][0]
        self.assertIsNone(o4["person"])
        self.assertIsNone(o4["ticket"])
        self.assertTrue(o4["all_staff_busy"])
        self.assertEqual(o4["dispatch_type"], "全员已派出·升级调度")
        self.assertIn("生产技术部", o4["notify_departments"])
        self.assertIn("调度指挥中心", o4["notify_departments"])
        self.assertTrue(any(p["id"] == "EMP008" for p in o4["standby_recall"]))

    def test_15_human_arbitration_confirm_reject_override(self):
        # 1) /roster/preview returns full staff list AND persists roster_snapshots
        csv_with_off = (
            self.sample_csv
            + "\n2026/12/20,EMP008,吴军,支护维护,支架维修二班,生产技术部,否"
        ).encode("utf-8")
        prev = self.client.post(
            "/roster/preview",
            headers={"X-Mine": "1"},
            data={"csv": (io.BytesIO(csv_with_off), "roster.csv")},
        )
        self.assertEqual(prev.status_code, 200)
        staff = prev.json["staff"]["2026-12-20"]
        self.assertEqual(len(staff), 8)
        self.assertFalse(next(p for p in staff if p["id"] == "EMP008")["duty"])
        self.assertEqual(len(app.load_roster_snapshot("2026-12-20")), 8)

        # 2) Seed two live orders via mocked vision + dispatch
        router_ok = json.dumps(
            {
                "primary_scene": "large_coal",
                "visible_elements": {"conveyor_belt": True, "guard_plates": False, "miners": 0},
                "brief": "大块煤",
            }
        )
        vis_ok = json.dumps(
            {"visual_observations": "2块", "risks": [{"code": "R01", "evidence": "2块大煤"}], "uncertain": False, "summary": "中风险"}
        )
        disp_ok = json.dumps(
            {"id": "EMP004", "matched_role": "机电维修", "is_emergency_fallback": False, "notify_departments": ["生产部"], "reason": "在岗"}
        )
        with patch.object(app, "ask", side_effect=[router_ok, vis_ok, disp_ok]):
            s1 = self._scan(mode="live", codes=("R01",), filename="a.png", csv_bytes=csv_with_off)
        t1 = s1.json["agent2"][0]["ticket"]
        self.assertTrue(t1)

        with patch.object(app, "ask", side_effect=[router_ok, vis_ok, disp_ok]):
            s2 = self._scan(mode="live", codes=("R01",), filename="b.png", csv_bytes=csv_with_off, use_cache="0")
        t2 = s2.json["agent2"][0]["ticket"]
        self.assertTrue(t2)

        # 3) Security header & validation checks
        self.assertEqual(self.client.post("/arbitrate", json={"action": "confirm"}).status_code, 403)
        self.assertEqual(
            self.client.post("/arbitrate", headers={"X-Mine": "1"}, json={"action": "invalid"}).status_code,
            400,
        )
        self.assertEqual(
            self.client.post("/arbitrate", headers={"X-Mine": "1"}, json={"action": "override", "risk_code": "R99"}).status_code,
            400,
        )

        # 4) confirm updates existing order
        r_conf = self.client.post(
            "/arbitrate",
            headers={"X-Mine": "1"},
            json={"file": "a.png", "day": "2026-12-20", "demo": False, "action": "confirm", "ticket": t1, "risk_code": "R01"},
        )
        self.assertEqual(r_conf.status_code, 200)
        self.assertEqual(r_conf.json["status_label"], "人工已确认")
        self.assertTrue(r_conf.json["persisted"])

        # 5) reject marks existing order rejected=True
        r_rej = self.client.post(
            "/arbitrate",
            headers={"X-Mine": "1"},
            json={"file": "b.png", "day": "2026-12-20", "demo": False, "action": "reject", "ticket": t2, "note": "阴影误报"},
        )
        self.assertEqual(r_rej.status_code, 200)
        self.assertEqual(r_rej.json["status_label"], "已驳回误报")

        # 6) live override with risk_code="R03" and busy_ids=["EMP007"] -> Agent 2 auto-escalates to EMP011
        disp_em = json.dumps(
            {"id": "EMP011", "matched_role": "应急值班", "is_emergency_fallback": True, "notify_departments": ["生产技术部"], "reason": "专责满载应急兜底"}
        )
        with patch.object(app, "ask", side_effect=[disp_em]):
            r_ov = self.client.post(
                "/arbitrate",
                headers={"X-Mine": "1"},
                json={
                    "file": "a.png",
                    "day": "2026-12-20",
                    "demo": False,
                    "action": "override",
                    "ticket": t1,
                    "risk_code": "R03",
                    "busy_ids": ["EMP007"],
                    "note": "人工判定为护帮板异常",
                },
            )
        self.assertEqual(r_ov.status_code, 200)
        self.assertEqual(r_ov.json["status_label"], "人工判定有问题 · 已自动派单")
        ord_ov = r_ov.json["dispatch_order"]
        self.assertEqual(ord_ov["person"]["id"], "EMP011")
        self.assertEqual(ord_ov["dispatch_type"], "专责满载·应急兜底")
        self.assertEqual(ord_ov["notify_departments"], ["生产技术部"])
        new_ticket = ord_ov["ticket"]
        self.assertTrue(new_ticket)

        # 7) live override with all relevant staff busy -> Agent 2 escalates & suggests standby recall EMP008
        r_ov_busy = self.client.post(
            "/arbitrate",
            headers={"X-Mine": "1"},
            json={
                "file": "c.png",
                "day": "2026-12-20",
                "demo": False,
                "action": "override",
                "risk_code": "R03",
                "busy_ids": ["EMP007", "EMP011", "EMP012"],
                "note": "全员满载测试",
            },
        )
        self.assertEqual(r_ov_busy.status_code, 200)
        ord_busy = r_ov_busy.json["dispatch_order"]
        self.assertTrue(ord_busy["all_staff_busy"])
        self.assertEqual(ord_busy["dispatch_type"], "全员已派出·升级调度")
        self.assertIn("生产技术部", ord_busy["notify_departments"])
        self.assertIn("调度指挥中心", ord_busy["notify_departments"])
        self.assertTrue(any(p["id"] == "EMP008" for p in ord_busy["standby_recall"]))

        # 8) override with risk_code="" clears order (rejected=True, dispatch_order=None)
        r_ov_clear = self.client.post(
            "/arbitrate",
            headers={"X-Mine": "1"},
            json={
                "file": "b.png",
                "day": "2026-12-20",
                "demo": False,
                "action": "override",
                "ticket": t2,
                "risk_code": "",
                "note": "确认无风险",
            },
        )
        self.assertEqual(r_ov_clear.status_code, 200)
        self.assertEqual(r_ov_clear.json["status_label"], "人工判定没问题")
        self.assertIsNone(r_ov_clear.json["dispatch_order"])

        orders = {o["order"]["ticket"]: o for o in self.client.get("/orders").json}
        self.assertEqual(len(orders), 3)
        self.assertTrue(orders[t1]["superseded"])
        self.assertTrue(orders[t2]["rejected"])
        self.assertEqual(orders[new_ticket]["order"]["person"]["id"], "EMP011")

        # Verify arbitrations audit table has all 5 persisted records
        with app.closing(app.db()) as con:
            arb_cnt = con.execute("SELECT COUNT(*) FROM arbitrations").fetchone()[0]
        self.assertEqual(arb_cnt, 5)

        # 9) demo=True override runs Agent 2 deterministically and does NOT persist to SQLite
        r_demo = self.client.post(
            "/arbitrate",
            headers={"X-Mine": "1"},
            json={
                "file": "demo.png",
                "day": "2026-12-20",
                "demo": True,
                "action": "override",
                "risk_code": "R06",
                "staff": staff,
                "busy_ids": [],
            },
        )
        self.assertEqual(r_demo.status_code, 200)
        self.assertFalse(r_demo.json["persisted"])
        self.assertEqual(r_demo.json["dispatch_order"]["person"]["id"], "EMP001")
        with app.closing(app.db()) as con:
            arb_cnt_after = con.execute("SELECT COUNT(*) FROM arbitrations").fetchone()[0]
        self.assertEqual(arb_cnt_after, 5)

    def test_16_bbox_normalization_and_demo_annotations(self):
        # 1) [[x1,y1,x2,y2]] normal list
        self.assertEqual(app.normalize_bboxes({"bboxes": [[100, 200, 400, 600]]}), [[100, 200, 400, 600]])
        # 2) single [x1,y1,x2,y2] fallback + reversed coords + clamping
        self.assertEqual(app.normalize_bboxes({"bbox": [800, 1200, 200, -10]}), [[200, 0, 800, 1000]])
        # 3) 0..1 float normalized coords scaled to 0..1000
        self.assertEqual(app.normalize_bboxes({"bbox_2d": [[0.1, 0.2, 0.5, 0.8]]}), [[100, 200, 500, 800]])
        # 4) degenerate tiny box filtered out
        self.assertEqual(app.normalize_bboxes({"bboxes": [[100, 100, 102, 200], "bad", [1, 2]]}), [])

        # 5) arbitrate_vision preserves normalized bboxes & merges on R03 + R04 -> R05
        v = {
            "risks": [
                {"code": "R03", "evidence": "一般歪斜", "bboxes": [[100, 50, 300, 200]]},
                {"code": "R04", "evidence": "90度悬垂", "bboxes": [[500, 40, 700, 320]]},
            ],
            "uncertain": False,
        }
        out = app.arbitrate_vision(v, ["R03", "R04", "R05"])
        self.assertEqual([r["code"] for r in out["risks"]], ["R05"])
        self.assertEqual(out["risks"][0]["bboxes"], [[100, 50, 300, 200], [500, 40, 700, 320]])

        # 6) demo scan returns non-empty normalized 0..1000 bboxes for FALLBACK and R08
        for fname in ("FALLBACK_000000000006.jpg", "R08_000000000007.jpg"):
            res = self._scan(mode="demo", codes=tuple(app.RISKS.keys()), filename=fname)
            self.assertEqual(res.status_code, 200)
            a1_boxes = res.json["agent1"]["risks"][0]["bboxes"]
            a2_boxes = res.json["agent2"][0]["risk"]["bboxes"]
            self.assertTrue(len(a1_boxes) >= 1)
            self.assertEqual(a1_boxes, a2_boxes)
            for bx1, by1, bx2, by2 in a1_boxes:
                self.assertTrue(0 <= bx1 < bx2 <= 1000 and 0 <= by1 < by2 <= 1000)

        # 7) uncertain demo case marks uncertain=True with low confidence, normalized bbox, and holds back agent2 dispatch
        u_res = self._scan(mode="demo", codes=tuple(app.RISKS.keys()), filename="UNCERTAIN_000000000005.jpg")
        self.assertEqual(u_res.status_code, 200)
        self.assertTrue(u_res.json["agent1"]["uncertain"])
        self.assertEqual(u_res.json["agent1"]["risks"][0]["confidence"], "low")
        self.assertTrue(len(u_res.json["agent1"]["risks"][0]["bboxes"]) >= 1)
        self.assertEqual(u_res.json["agent2"], [])

    def test_17_bus_arbitration_multirole_and_todo_queue(self):
        # Build full 12-person roster matching official 值班表.csv structure
        full_csv = (
            ",".join(app.FIELDS)
            + "\n2026/12/20,EMP001,张伟,安全管理,一采区安全组,安全监察部,是"
            + "\n2026/12/20,EMP002,王芳,安全管理,二采区安全组,安全监察部,否"
            + "\n2026/12/20,EMP003,陈建国,安全管理,综采安全组,安全监察部,是"
            + "\n2026/12/20,EMP004,李强,机电维修,综采机电一队,机电运输部,是"
            + "\n2026/12/20,EMP005,刘洋,机电维修,综采机电二队,机电运输部,否"
            + "\n2026/12/20,EMP006,黄浩,机电维修,皮带运输检修班,机电运输部,是"
            + "\n2026/12/20,EMP007,陈杰,支护维护,支架维修一班,生产技术部,是"
            + "\n2026/12/20,EMP008,吴军,支护维护,支架维修二班,生产技术部,否"
            + "\n2026/12/20,EMP009,杨磊,一线人员,一班班组长,生产部,否"
            + "\n2026/12/20,EMP010,周敏,一线人员,二班班组长,生产部,否"
            + "\n2026/12/20,EMP011,赵刚,应急值班,全矿区应急组,调度指挥中心,是"
            + "\n2026/12/20,EMP012,孙涛,应急值班,矿井救援备勤组,调度指挥中心,是"
        ).encode("utf-8")
        people = app.roster_for_day(full_csv, date(2026, 12, 20))

        # 1) Dedup (2x R03) + Near-class upgrade (R01+R02 -> R02) + Priority preemption (R06 before R08) + uncertain held back
        events = [
            {"file": "f1_r06.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R06", "evidence": "倚靠", "confidence": "high"}]}},
            {"file": "f2_r03a.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R03", "evidence": "歪斜A", "confidence": "high"}]}},
            {"file": "f3_r03b.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R03", "evidence": "歪斜B", "confidence": "high"}]}},
            {"file": "f4_r01.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R01", "evidence": "2块", "confidence": "high"}]}},
            {"file": "f5_r02.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R02", "evidence": "3块", "confidence": "high"}]}},
            {"file": "f6_r08.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R08", "evidence": "摔倒", "confidence": "high"}]}},
            {"file": "f7_unc.jpg", "agent1": {"uncertain": True, "risks": [{"code": "R07", "evidence": "疑似翻越", "confidence": "low"}]}},
        ]
        res = self.client.post(
            "/batch/arbitrate",
            headers={"X-Mine": "1"},
            json={"day": "2026-12-20", "demo": True, "events": events, "staff": people},
        )
        self.assertEqual(res.status_code, 200)
        body = res.json
        log_types = {l["type"] for l in body["bus_logs"]}
        self.assertIn("merge_upgrade", log_types)
        self.assertIn("dedup", log_types)
        self.assertIn("priority_preempt", log_types)
        self.assertEqual(body["uncertain_files"], ["f7_unc.jpg"])

        # High-risk R02 & R08 must precede mid-risk R03 & R06
        inc_codes = [i["code"] for i in body["incidents"]]
        self.assertEqual(inc_codes[:2], ["R02", "R08"])
        self.assertEqual(set(inc_codes[2:]), {"R03", "R06"})

        # R02 has 3 required roles (一线人员, 机电维修, 安全管理) -> all 3 dispatched; 生产部 notified
        inc_r02 = next(i for i in body["incidents"] if i["code"] == "R02")
        self.assertEqual(len(inc_r02["role_assignments"]), 3)
        self.assertEqual(set(a["role"] for a in inc_r02["role_assignments"]), {"一线人员", "机电维修", "安全管理"})
        self.assertIn("生产部", inc_r02["notify_departments"])

        # R03 merged 2 images into 1 incident with 1 role assignment
        inc_r03 = next(i for i in body["incidents"] if i["code"] == "R03")
        self.assertEqual(len(inc_r03["source_files"]), 2)
        self.assertEqual(len(inc_r03["role_assignments"]), 1)

        # Staff overview has 3 buckets & demo=True does not write orders SQLite
        ov = body["staff_overview"]
        self.assertEqual(
            len(ov["busy_staff"]) + len(ov["idle_staff"]) + len(ov["off_duty_staff"]),
            12,
        )
        self.assertEqual(self.client.get("/orders").json, [])

        # 2) R03 + R04 merge upgrade -> R05 (2 roles: 支护维护, 安全管理) with NO dept notification when both idle
        r_gp = self.client.post(
            "/batch/arbitrate",
            headers={"X-Mine": "1"},
            json={
                "day": "2026-12-20",
                "demo": True,
                "events": [
                    {"file": "gp1.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R03", "evidence": "一般"}]}},
                    {"file": "gp2.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R04", "evidence": "90度"}]}},
                ],
                "staff": people,
            },
        ).json
        self.assertEqual([i["code"] for i in r_gp["incidents"]], ["R05"])
        self.assertEqual(len(r_gp["incidents"][0]["role_assignments"]), 2)
        self.assertEqual(r_gp["dept_notifications"], [])

        # 3) Exhaustion Todo queueing: 3x R06 + 1x R07 with only 2 安全管理 + 2 应急 -> must queue onto least-loaded & notify 安全监察部
        r_q = self.client.post(
            "/batch/arbitrate",
            headers={"X-Mine": "1"},
            json={
                "day": "2026-12-20",
                "demo": True,
                "events": [
                    {"file": "b1.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R06", "evidence": "1"}]}},
                    {"file": "b2.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R07", "evidence": "2"}]}},
                    {"file": "b3.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R02", "evidence": "3"}]}},
                    {"file": "b4.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R08", "evidence": "4"}]}},
                    {"file": "b5.jpg", "agent1": {"uncertain": False, "risks": [{"code": "R05", "evidence": "5"}]}},
                ],
                "staff": people,
            },
        ).json
        self.assertGreaterEqual(r_q["agent2_stats"]["queued_todos"], 1)
        depts = {d["department"] for d in r_q["dept_notifications"]}
        self.assertIn("生产部", depts)
        self.assertIn("安全监察部", depts)


if __name__ == "__main__":
    unittest.main()
