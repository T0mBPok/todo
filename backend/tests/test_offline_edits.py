from test_api import client, task


def test_offline_edit_and_lost_response_retry(client):
    api, _ = client
    original = api.post('/api/tasks', json=task()).json()
    changes = {**task('12:00', '13:00'), 'title': 'Локальная правка'}
    body = {'expected': original, 'changes': changes}
    path = '/api/tasks/' + original['id'] + '/offline-edit'
    result = api.put(path, json=body)
    assert result.status_code == 200, result.text
    again = api.put(path, json=body)
    assert again.status_code == 200, again.text
    assert again.json() == result.json()
    assert len(api.get('/api/tasks').json()) == 1


def test_remote_changes_are_not_overwritten(client):
    api, _ = client
    original = api.post('/api/tasks', json=task()).json()
    path = '/api/tasks/' + original['id']
    assert api.put(path, json={**task(), 'description': 'С другого устройства'}).status_code == 200
    response = api.put(path + '/offline-edit', json={
        'expected': original, 'changes': {**task(), 'title': 'Без сети'}})
    assert response.status_code == 409, response.text
    assert api.get('/api/tasks').json()[0]['description'] == 'С другого устройства'


def test_deleted_event_is_not_recreated(client):
    api, _ = client
    original = api.post('/api/tasks', json=task()).json()
    path = '/api/tasks/' + original['id']
    assert api.delete(path).status_code == 204
    assert api.put(path + '/offline-edit', json={'expected': original, 'changes': task()}).status_code == 404
    assert api.get('/api/tasks').json() == []


def test_series_and_mismatched_event_cannot_be_replayed(client):
    api, _ = client
    series = api.post('/api/tasks', json={**task(), 'recurrence': {'frequency': 'weekly', 'timezone': 'Asia/Tomsk'}}).json()
    response = api.put('/api/tasks/' + series['id'] + '/offline-edit', json={'expected': series, 'changes': task()})
    assert response.status_code == 409
    first = api.post('/api/tasks', json=task()).json()
    second = api.post('/api/tasks', json=task('14:00', '15:00')).json()
    response = api.put('/api/tasks/' + second['id'] + '/offline-edit', json={'expected': first, 'changes': task()})
    assert response.status_code == 422
