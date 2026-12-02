from celery import shared_task


@shared_task
def remind_missing_timesheets():
    from .services import remind_missing

    return remind_missing()


@shared_task
def remind_pending_approvals():
    from .services import remind_pending_approvals as run

    return run()
