"""Offline routing checks against official R01-R08 definitions & TA escalation scenarios.
No vision or language model calls.
"""
import json
import os
from datetime import date
from pathlib import Path

from app import RISKS, roster_for_day, route


def staff(uid, job, duty=True, dept="值班组", parent="上级部门"):
    return dict(id=uid, job=job, duty=duty, name=f"员工{uid}", dept=dept, parent=parent)


if __name__ == "__main__":
    records = []

    # 8 official risks × 3 scenarios = 24 cases
    for code, info in RISKS.items():
        primary_role = info["roles"][0]
        specialist_on = staff("01", primary_role, duty=True, dept=f"{primary_role}组", parent="生产技术部")
        specialist_off = [
            staff(f"OFF_{i}", r, duty=False, dept=f"{r}班", parent="生产部")
            for i, r in enumerate(info["roles"])
        ]
        emergency = staff("02", "应急值班", duty=True, dept="全矿区应急组", parent="调度指挥中心")
        other = staff("03", "文档整理", duty=True, dept="行政组", parent="综合办")

        scenarios = [
            ("专责在岗", [other, emergency, specialist_on], "01", False, []),
            ("缺岗应急兜底+通知上级部门", [other, emergency] + specialist_off, "02", True, ["生产部"]),
            ("无应急转人工", [other] + specialist_off, None, False, ["生产部"]),
        ]
        for scenario, pool, expected_id, expected_fb, expected_notify in scenarios:
            order = route(dict(code=code), pool, demo=True)
            actual_id = (order["person"] or {}).get("id")
            actual_fb = order["is_emergency_fallback"]
            actual_notify = order["notify_departments"]
            records.append(
                dict(
                    code=code,
                    scenario=scenario,
                    expected=expected_id,
                    actual=actual_id,
                    is_emergency_fallback=actual_fb,
                    notify_departments=actual_notify,
                )
            )
            assert expected_id == actual_id, f"{code} {scenario}: {actual_id} != {expected_id}"
            assert expected_fb == actual_fb, f"{code} {scenario}: fallback {actual_fb} != {expected_fb}"
            assert expected_notify == actual_notify, f"{code} {scenario}: notify {actual_notify} != {expected_notify}"

    # 2 full-roster escalation scenarios matching real 值班表.csv structure
    roster_csv_path = Path(
        os.getenv("MINE_ROSTER_CSV")
        or (Path(__file__).resolve().parent.parent / "mine" / "值班表.csv")
    )
    if roster_csv_path.is_file():
        all_people = roster_for_day(roster_csv_path.read_bytes(), date(2026, 12, 20))
    else:
        all_people = [
            staff("EMP001", "安全管理", True, "一采区安全组", "安全监察部"),
            staff("EMP004", "机电维修", True, "综采机电一队", "机电运输部"),
            staff("EMP009", "一线人员", False, "一班班组长", "生产部"),
            staff("EMP010", "一线人员", False, "二班班组长", "生产部"),
            staff("EMP011", "应急值班", True, "全矿区应急组", "调度指挥中心"),
            staff("EMP012", "应急值班", True, "矿井救援备勤组", "调度指挥中心"),
        ]

    # Case 25: 一线人员 all off-duty -> 生产部 + EMP011 赵刚
    order_absent = route(
        dict(code="R06", name="矿工倚靠（按一线人员处理）", required_roles=["一线人员"]),
        all_people,
        demo=True,
    )
    records.append(
        dict(
            code="R06-ABSENT",
            scenario="全员值班表-一线人员全休班转应急并通知生产部",
            expected="EMP011",
            actual=(order_absent["person"] or {}).get("id"),
            is_emergency_fallback=order_absent["is_emergency_fallback"],
            notify_departments=order_absent["notify_departments"],
        )
    )
    assert order_absent["person"]["id"] == "EMP011"
    assert order_absent["is_emergency_fallback"] is True
    assert order_absent["notify_departments"] == ["生产部"]

    # Case 26: R08 tumble - 安全管理 on-duty, 班组长 (matched via 所属部门) off-duty -> 派给 EMP001 并通知 生产部
    order_partial = route(dict(code="R08"), all_people, demo=True)
    records.append(
        dict(
            code="R08-PARTIAL",
            scenario="全员值班表-安全管理在岗且班组长缺岗通知生产部",
            expected="EMP001",
            actual=(order_partial["person"] or {}).get("id"),
            is_emergency_fallback=order_partial["is_emergency_fallback"],
            notify_departments=order_partial["notify_departments"],
        )
    )
    assert order_partial["person"]["id"] == "EMP001"
    assert order_partial["is_emergency_fallback"] is False
    assert order_partial["notify_departments"] == ["生产部"]

    # Case 27: R03 specialist busy -> free emergency fallback + notify 生产技术部
    order_busy1 = route(dict(code="R03"), all_people, demo=True, busy_ids={"EMP007"})
    records.append(
        dict(
            code="R03-BUSY",
            scenario="专责已派出-转空闲应急兜底并通知生产技术部",
            expected="EMP011",
            actual=(order_busy1["person"] or {}).get("id"),
            is_emergency_fallback=order_busy1["is_emergency_fallback"],
            notify_departments=order_busy1["notify_departments"],
        )
    )
    assert order_busy1["person"]["id"] == "EMP011"
    assert order_busy1["is_emergency_fallback"] is True
    assert order_busy1["dispatch_type"] == "专责满载·应急兜底"
    assert order_busy1["notify_departments"] == ["生产技术部"]

    # Case 28: R03 specialist & all emergency staff busy -> escalate + standby recall
    order_busy2 = route(dict(code="R03"), all_people, demo=True, busy_ids={"EMP007", "EMP011", "EMP012"})
    records.append(
        dict(
            code="R03-EXHAUSTED",
            scenario="专责与应急全员已派出-升级调度并推荐召回休班",
            expected=None,
            actual=(order_busy2["person"] or {}).get("id"),
            is_emergency_fallback=order_busy2["is_emergency_fallback"],
            notify_departments=order_busy2["notify_departments"],
        )
    )
    assert order_busy2["person"] is None
    assert order_busy2["all_staff_busy"] is True
    assert "生产技术部" in order_busy2["notify_departments"]
    assert "调度指挥中心" in order_busy2["notify_departments"]
    assert any(p["id"] == "EMP008" for p in order_busy2["standby_recall"])

    Path("docs/cases.json").write_text(
        json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(len(records), "passed")
