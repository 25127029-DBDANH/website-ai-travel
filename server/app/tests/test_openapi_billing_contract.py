"""Billing documentation contract. PyYAML is supplied indirectly by uvicorn[standard]."""

import json
from pathlib import Path
from uuid import UUID

import pytest
import yaml

import main
from app.db.models import User
from app.services import billing_service as billing

ROOT = Path(__file__).resolve().parents[3]
DOC = ROOT / "docs/openapi.yaml"


@pytest.fixture(scope="module")
def spec():
    return yaml.safe_load(DOC.read_text(encoding="utf-8"))


def test_plan_codes(spec):
    catalog = json.loads((ROOT / "server/app/core/data/plans.json").read_text(encoding="utf-8"))
    expected = {plan["code"] for plan in catalog["plans"]}
    schemas = spec["components"]["schemas"]
    runtime = main.app.openapi()["components"]["schemas"]
    names = {
        name
        for source in (runtime, schemas)
        for name, schema in source.items()
        if "plan_code" in schema.get("properties", {})
    }
    assert names
    for name in names:
        plan_code = schemas[name]["properties"]["plan_code"]
        codes = set(plan_code["enum"])
        assert codes - {None} == expected, name
        if None in codes:
            assert isinstance(plan_code["type"], list) and "null" in plan_code["type"], name


def test_retired_trip_pass_absent():
    assert "trip_pass" not in DOC.read_text(encoding="utf-8")


def test_quota_error_scopes(spec):
    owner = UUID(int=1)
    keys = [
        billing.build_owner_key(User(id=owner), None),
        billing.build_owner_key(None, str(owner)),
        billing.ip_owner_key("192.0.2.1"),
    ]
    expected = {billing._quota_error(key, "ai_trips", 1, 1, "free").scope for key in keys}
    response = spec["paths"]["/api/v1/ai/generate"]["post"]["responses"]["402"]
    ref = response["content"]["application/json"]["schema"]["$ref"]
    scope = spec["components"]["schemas"][ref.split("/")[-1]]["properties"]["scope"]
    assert {value for option in scope["anyOf"] for value in option.get("enum", [])} == expected


def test_documented_billing_paths_exist(spec):
    paths = {path for path in spec["paths"] if path.startswith("/api/v1/billing/")}
    assert paths
    assert paths <= main.app.openapi()["paths"].keys()


def test_checkout_availability_contract(spec):
    for contract in (spec, main.app.openapi()):
        plans = contract["components"]["schemas"]["BillingPlansOut"]
        assert "checkout_enabled" in plans["required"]
        assert plans["properties"]["checkout_enabled"]["type"] == "boolean"
        me = contract["components"]["schemas"]["BillingMeOut"]
        assert "checkout_enabled" in me["required"]
        assert me["properties"]["checkout_enabled"]["type"] == "boolean"
        responses = contract["paths"]["/api/v1/billing/checkout"]["post"]["responses"]
        assert responses["403"]["description"] == "MOCK_PAYMENT_DISABLED"
