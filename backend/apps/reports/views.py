"""Reports: a catalog of what the viewer may open, each report as JSON or CSV, and the admin overview."""
from itertools import islice

from django.http import Http404, StreamingHttpResponse
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.views import APIView

from .access import allowed_reports
from .tables import MAX_ROWS, REGISTRY, csv_lines, parse_filters, run


class AvailableReports(APIView):
    """The reports this person may open, with their filters and options."""

    def get(self, request):
        names = allowed_reports(request.user)
        return Response({"reports": names, "catalog": [REGISTRY[n].meta() for n in names]})


class ReportView(APIView):
    """GET /api/reports/<name>/?from=&to=&project=&user=&department=&<option>=   (&export=csv for a download)"""

    def get(self, request, name):
        rep = REGISTRY.get(name)
        if not rep:
            raise Http404
        if name not in allowed_reports(request.user):
            raise PermissionDenied("Your role can't open this report.")
        f = parse_filters(request, rep)
        result = run(rep, request.user, f)
        if request.query_params.get("export") == "csv":
            stamp = f"{f.start}_{f.end}" if f.start else timezone.localdate().isoformat()
            res = StreamingHttpResponse(csv_lines(result), content_type="text/csv; charset=utf-8")
            res["Content-Disposition"] = f'attachment; filename="tracker-{name.replace("_", "-")}-{stamp}.csv"'
            res["Cache-Control"] = "no-store"
            return res
        rows = list(islice(result["rows"], MAX_ROWS + 1))
        return Response({
            **result,
            "report": rep.meta(),
            "filters": {"from": f.start, "to": f.end, "project": f.project, "user": f.user, "department": f.department, **f.options},
            "rows": rows[:MAX_ROWS],
            "truncated": len(rows) > MAX_ROWS,
        })
