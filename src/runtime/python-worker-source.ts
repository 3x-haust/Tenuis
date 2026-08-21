export const PYTHON_CAPABILITY_WORKER = String.raw`
import json
import re
import sys

SYMBOL = re.compile(r"\b(?:class|function|const|let|var|interface|type|def)\s+([A-Za-z_]\w*)")

def execute(request):
    capability = request["capability"]
    data = request["input"]
    if capability == "searchText":
        matches = []
        query = data["query"].lower()
        for document in data["documents"]:
            for index, line in enumerate(document["text"].split("\n")):
                column = line.lower().find(query)
                if column < 0:
                    continue
                matches.append({"documentId": document["documentId"], "line": index + 1, "column": column + 1, "preview": line})
                if len(matches) >= data["limit"]:
                    return {"matches": matches}
        return {"matches": matches}
    if capability == "searchSymbol":
        symbols = []
        query = data["query"].lower()
        for document in data["documents"]:
            for index, line in enumerate(document["text"].split("\n")):
                for match in SYMBOL.finditer(line):
                    name = match.group(1)
                    if query not in name.lower():
                        continue
                    symbols.append({"documentId": document["documentId"], "line": index + 1, "name": name, "declaration": line.strip()})
                    if len(symbols) >= data["limit"]:
                        return {"symbols": symbols}
        return {"symbols": symbols}
    if capability == "readRanges":
        by_id = {document["documentId"]: document for document in data["documents"]}
        documents = []
        for item in data["ranges"]:
            lines = by_id[item["documentId"]]["text"].split("\n")
            documents.append({**item, "text": "\n".join(lines[item["startLine"] - 1:item["endLine"]])})
        return {"documents": documents}
    if capability == "getDiagnostics":
        return {"diagnostics": data["diagnostics"]}
    raise ValueError("unsupported capability")

for line in sys.stdin:
    try:
        envelope = json.loads(line)
        output = execute(envelope["request"])
        response = {"id": envelope["id"], "ok": True, "output": output}
    except Exception:
        response = {"id": envelope.get("id", "invalid") if "envelope" in locals() else "invalid", "ok": False}
    print(json.dumps(response, separators=(",", ":"), ensure_ascii=False), flush=True)
`
