# Petit serveur local SANS cache : chaque rechargement prend la dernière version des fichiers.
# Lancement :  python3 serveur.py   puis ouvrir http://localhost:8000
import http.server, functools, os

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Expires', '0')
        super().end_headers()

os.chdir(os.path.dirname(os.path.abspath(__file__)))
print('Serveur sur http://localhost:8000  (Ctrl+C pour arrêter)')
http.server.ThreadingHTTPServer(('', 8000), NoCache).serve_forever()
