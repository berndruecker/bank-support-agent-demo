"""Minimal MCP mock server for the bank-support-agent demo.

Uses the official `mcp` Python SDK (FastMCP) so the SSE transport is wire-spec
compliant — sse-starlette in the original demo emits an absolute `endpoint`
event URL that Camunda's MCP SDK rejects.

Run:
    uvicorn mock_mcp_server:app --host 0.0.0.0 --port 9201

Then point the BPMN at:
    data.transport.sse.url = http://localhost:9201/sse
"""

from __future__ import annotations

import logging
import uuid
from datetime import datetime
from typing import Any

from mcp.server.fastmcp import FastMCP

logging.basicConfig(level=logging.INFO, format="%(asctime)s | %(levelname)s | %(message)s")
log = logging.getLogger("mock-mcp")

mcp = FastMCP(name="account-support-mcp", host="0.0.0.0", port=9201)


MOCK_CUSTOMERS: dict[str, dict[str, Any]] = {
    "CUST001": {
        "customer_id": "CUST001",
        "name": "John Smith",
        "email": "john.smith@email.com",
        "phone": "+1-555-0123",
        "address": "123 Main St, New York, NY 10001",
        "kyc_status": "VERIFIED",
    },
    "42": {
        "customer_id": "42",
        "name": "Bernd Ruecker",
        "email": "bernd.it.depends.ruecker@gmail.com",
        "phone": "+49-555-0042",
        "address": "Hauptstrasse 123, 10115 Berlin, Germany",
        "kyc_status": "VERIFIED",
    },
}

MOCK_IDENTIFIERS: dict[str, str] = {
    "ACC123456789": "CUST001",
    "ACC555666778": "42",
    "****1234": "CUST001",
    "42": "42",
}

MOCK_PRODUCTS: dict[str, list[dict[str, Any]]] = {
    "CUST001": [
        {
            "product_id": "CHK001",
            "type": "checking_account",
            "status": "active",
            "balance": 2500.00,
            "swift_code": "CHASUS33",
            "bank_name": "Chase Bank",
            "routing_number": "021000021",
            "account_number": "ACC123456789",
        }
    ],
    "42": [
        {
            "product_id": "CHK042",
            "type": "checking_account",
            "status": "active",
            "balance": 5000.00,
            "swift_code": "BOFAUS3N",
            "bank_name": "Bank of America",
            "routing_number": "026009593",
            "account_number": "ACC555666778",
        },
        {
            "product_id": "SAV042",
            "type": "savings_account",
            "status": "active",
            "balance": 50000.00,
            "swift_code": "BOFAUS3N",
            "bank_name": "Bank of America",
            "routing_number": "026009593",
            "account_number": "SAV555666778",
        },
        {
            "product_id": "CC042",
            "type": "credit_card",
            "status": "active",
            "limit": 15000.00,
        },
    ],
}

ACCOUNT_STATUS: dict[str, str] = {
    "CHK001": "active",
    "CHK042": "active",
    "SAV042": "active",
    "CC042": "active",
}


@mcp.tool()
def search_customer(identifier: str) -> dict[str, Any]:
    """Search for a customer by account number, card last-4, or SWIFT/BIC code."""
    log.info("search_customer identifier=%s", identifier)
    cid = MOCK_IDENTIFIERS.get(identifier)
    if not cid:
        return {"success": False, "error": "Customer not found", "identifier": identifier}
    return {"success": True, "customer_id": cid, "identifier": identifier, "timestamp": datetime.utcnow().isoformat()}


@mcp.tool()
def get_customer_profile(customer_id: str) -> dict[str, Any]:
    """Get a customer's profile (name, contact, KYC)."""
    log.info("get_customer_profile customer_id=%s", customer_id)
    c = MOCK_CUSTOMERS.get(customer_id)
    if not c:
        return {"success": False, "error": "Customer not found", "customer_id": customer_id}
    return {"success": True, **c, "timestamp": datetime.utcnow().isoformat()}


@mcp.tool()
def get_active_products(customer_id: str) -> dict[str, Any]:
    """List all active products (accounts/cards/loans) for a customer."""
    log.info("get_active_products customer_id=%s", customer_id)
    products = MOCK_PRODUCTS.get(customer_id, [])
    if not products:
        return {"success": False, "error": "No products found", "customer_id": customer_id}
    return {"success": True, "customer_id": customer_id, "products": products, "total_products": len(products)}


@mcp.tool()
def freeze_account(account_id: str) -> dict[str, Any]:
    """Freeze a customer's account."""
    log.info("freeze_account account_id=%s", account_id)
    if account_id not in ACCOUNT_STATUS:
        return {"success": False, "error": "Account not found", "account_id": account_id}
    ACCOUNT_STATUS[account_id] = "frozen"
    for products in MOCK_PRODUCTS.values():
        for p in products:
            if p["product_id"] == account_id:
                p["status"] = "frozen"
    return {
        "success": True,
        "account_id": account_id,
        "action": "freeze",
        "new_status": "frozen",
        "reference_id": f"FRZ-{uuid.uuid4().hex[:8].upper()}",
        "timestamp": datetime.utcnow().isoformat(),
    }


@mcp.tool()
def unfreeze_account(account_id: str) -> dict[str, Any]:
    """Unfreeze a customer's account."""
    log.info("unfreeze_account account_id=%s", account_id)
    if account_id not in ACCOUNT_STATUS:
        return {"success": False, "error": "Account not found", "account_id": account_id}
    ACCOUNT_STATUS[account_id] = "active"
    for products in MOCK_PRODUCTS.values():
        for p in products:
            if p["product_id"] == account_id:
                p["status"] = "active"
    return {
        "success": True,
        "account_id": account_id,
        "action": "unfreeze",
        "new_status": "active",
        "reference_id": f"UFZ-{uuid.uuid4().hex[:8].upper()}",
        "timestamp": datetime.utcnow().isoformat(),
    }


@mcp.tool()
def reset_password(customer_id: str) -> dict[str, Any]:
    """Reset a customer's password and return a temporary one."""
    log.info("reset_password customer_id=%s", customer_id)
    if customer_id not in MOCK_CUSTOMERS:
        return {"success": False, "error": "Customer not found", "customer_id": customer_id}
    return {
        "success": True,
        "customer_id": customer_id,
        "action": "password_reset",
        "temporary_password": f"TEMP-{uuid.uuid4().hex[:8].upper()}",
        "expires_in_hours": 24,
        "reference_id": f"PWD-{uuid.uuid4().hex[:8].upper()}",
        "timestamp": datetime.utcnow().isoformat(),
    }


@mcp.tool()
def update_address(customer_id: str, new_address: str) -> dict[str, Any]:
    """Update the customer's mailing address."""
    log.info("update_address customer_id=%s", customer_id)
    c = MOCK_CUSTOMERS.get(customer_id)
    if not c:
        return {"success": False, "error": "Customer not found", "customer_id": customer_id}
    old = c["address"]
    c["address"] = new_address
    return {
        "success": True,
        "customer_id": customer_id,
        "action": "address_update",
        "old_address": old,
        "new_address": new_address,
        "reference_id": f"ADR-{uuid.uuid4().hex[:8].upper()}",
        "timestamp": datetime.utcnow().isoformat(),
    }


@mcp.tool()
def block_customer(customer_id: str) -> dict[str, Any]:
    """Block a customer for compliance/AML reasons. Freezes ALL products, cancels cards. Irreversible."""
    log.info("block_customer customer_id=%s", customer_id)
    products = MOCK_PRODUCTS.get(customer_id, [])
    if not products:
        return {"success": False, "error": "Customer not found", "customer_id": customer_id}
    affected = []
    for p in products:
        ACCOUNT_STATUS[p["product_id"]] = "blocked"
        p["status"] = "blocked"
        affected.append(p["product_id"])
    return {
        "success": True,
        "customer_id": customer_id,
        "action": "compliance_block",
        "affected_products": affected,
        "reference_id": f"BLK-{uuid.uuid4().hex[:8].upper()}",
        "timestamp": datetime.utcnow().isoformat(),
    }


@mcp.tool()
def get_banking_details(account_id: str) -> dict[str, Any]:
    """Get SWIFT/BIC + routing info for an account."""
    log.info("get_banking_details account_id=%s", account_id)
    for customer_id, products in MOCK_PRODUCTS.items():
        for p in products:
            if p["product_id"] != account_id:
                continue
            if p["type"] not in ("checking_account", "savings_account"):
                return {"success": False, "error": "Account type does not support international transfers", "account_id": account_id}
            return {
                "success": True,
                "banking_details": {
                    "account_id": account_id,
                    "customer_id": customer_id,
                    "account_type": p["type"],
                    "status": p["status"],
                    "swift_code": p.get("swift_code"),
                    "bic_code": p.get("swift_code"),
                    "bank_name": p.get("bank_name"),
                    "routing_number": p.get("routing_number"),
                    "account_number": p.get("account_number"),
                    "balance": p.get("balance"),
                },
            }
    return {"success": False, "error": "Account not found", "account_id": account_id}


# Expose ASGI app for uvicorn.
app = mcp.sse_app()


if __name__ == "__main__":
    mcp.run(transport="sse")
