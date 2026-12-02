from rest_framework.pagination import PageNumberPagination


class StandardPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 500

    def get_page_number(self, request, paginator):
        # A page past the end (e.g. after deleting the last item on the last page) returns the last page
        # instead of a 404, so a list never goes blank. Junk like ?page=abc still gets the usual error.
        number = super().get_page_number(request, paginator)
        try:
            return min(int(number), max(1, paginator.num_pages))
        except (TypeError, ValueError):
            return number
