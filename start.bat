@echo off
title IPL Mega Auction Server
cd /d "%~dp0"
echo Starting IPL Mega Auction...
start "" "http://localhost:8000"
python server.py
pause
