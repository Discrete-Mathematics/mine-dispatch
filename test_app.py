import unittest, tempfile, io, json
from unittest.mock import patch
import app

class Test(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        app.app.config["DB"] = tmp.name+"/test.sqlite"
        self.client = app.app.test_client()
        self.csv = ",".join(app.FIELDS)+"\n2026-01-01,01,甲,劳保,A,B,是\n2026-01-01,02,乙,消防,A,B,否\n2026-01-01,03,丙,应急,A,B,是"

    def scan(self, mode="demo"):
        b = io.BytesIO()
        app.Image.new("RGB",(50,50)).save(b,"PNG")
        b.seek(0)
        with patch.object(app,"KEY","test"):
            return self.client.post("/scan",headers={"X-Mine":"1"},data={
                "mode":mode,"code":["R01","R06"],"day":"2026-01-01",
                "csv":(io.BytesIO(self.csv.encode("gbk")),"test.csv"),
                "image":(b,"R01_R06_R07.png")})

    def test_demo(self):
        orders = self.scan().json["agent2"]
        self.assertEqual([a["person"]["id"] for a in orders],["01","03"])
        self.assertFalse(self.client.get("/orders").json)

    def test_empty(self):
        self.csv = self.csv.replace("B,是","B,否")
        self.assertFalse(any(a["ticket"] for a in self.scan().json["agent2"]))

    def test_duplicate(self):
        self.csv = self.csv.replace(",02,",",01,")
        self.assertEqual(self.scan().status_code,400)

    def test_retry(self):
        v = json.dumps(dict(uncertain=False,risks=[dict(code="R01",evidence="证据")]*2))
        with patch.object(app,"ask",side_effect=["bad",v,'{"id":"02","reason":"x"}']):
            a = self.scan("live").json["agent2"]
            self.assertEqual(a[0]["person"]["id"],"01")
            self.assertEqual(len(self.client.get("/orders").json),1)

    def test_failure(self):
        with patch.object(app,"ask",return_value="{}"):
            self.assertIsNone(self.scan("live").json["agent1"])

    def test_no_risk(self):
        with patch.object(app,"ask",return_value='{"risks":[],"uncertain":false}') as mock:
            self.assertEqual(self.scan("live").json["agent2"],[])
            mock.assert_called_once()

