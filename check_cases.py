"""Offline routing checks. No vision or language model calls."""
from app import RISKS, route
import json
from pathlib import Path

def staff(uid, job):
    return dict(id=uid, job=job, duty=True, name="模拟员工", dept="值班组", parent="调度室")

if __name__ == "__main__":
    records = []
    for code, job in zip(RISKS, ["安全帽","反光衣","区域管控","输送带","通道","消防","排水","救护"],strict=True):
        specialist = staff("01",job)
        emergency = staff("02","应急值班")
        other = staff("03","文档整理")
        for scenario, pool, expected in [
            ("专责",[other,emergency,specialist],"01"),
            ("应急",[other,emergency],"02"),
            ("转人工",[other],None)]:
            order=route(dict(code=code),pool,True)
            actual=(order["person"] or {}).get("id")
            records.append(dict(code=code,scenario=scenario,expected=expected,actual=actual))
            assert expected==actual
    Path("docs/cases.json").write_text(json.dumps(records,ensure_ascii=False,indent=2),encoding="utf8")
    print(len(records),"passed")

