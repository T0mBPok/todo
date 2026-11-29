let database
function open() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('impulse-offline', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('records')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }).catch(error => { database = null; throw error })
  return database
}

export const offlineStore = {
  async get(key) {
    const db = await open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('records', 'readonly')
      const request = tx.objectStore('records').get(key)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  },
  async update(key, change) {
    const db = await open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('records', 'readwrite')
      const store = tx.objectStore('records')
      let result
      const request = store.get(key)
      request.onsuccess = () => {
        try {
          result = change(request.result)
          if (result === undefined) store.delete(key)
          else store.put(result, key)
        } catch (error) { reject(error); tx.abort() }
      }
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error || Error('Local storage transaction aborted'))
    })
  }
}
