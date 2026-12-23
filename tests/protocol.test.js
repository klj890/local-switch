import test from 'node:test';
import assert from 'node:assert/strict';
import {siteHost,responseFailure,failureOf,requestInfo} from '../extension/diagnostics.js';

const socket='wss://socket.example.test/chat?token=secret';
const polling='https://realtime.example.test/socket.io/?EIO=4&transport=polling&sid=private';

test('WebSocket schemes are accepted without opening unrelated schemes',()=>{
  assert.equal(siteHost('ws://socket.example.test/chat'),'socket.example.test');
  assert.equal(siteHost(socket),'socket.example.test');
  assert.equal(siteHost('http://socket.example.test'),'socket.example.test');
  for(const url of ['ftp://socket.example.test/a','file:///tmp/a','chrome://extensions','data:text/plain,hello']) assert.equal(siteHost(url),'');
});

test('WebSocket handshake HTTP errors are recorded while 101 succeeds',()=>{
  assert.equal(responseFailure({url:socket,statusCode:101,tabId:1,type:'websocket'}),null);
  assert.equal(responseFailure({url:socket,statusCode:399,tabId:1,type:'websocket'}),null);
  for(const statusCode of [400,404,500,503]) {
    const failure=responseFailure({url:socket,statusCode,tabId:1,type:'websocket'});
    assert.equal(failure.host,'socket.example.test');
    assert.equal(failure.resourceType,'websocket');
    assert.equal(failure.code,'httpError');
    assert.equal(failure.status,statusCode);
    assert.doesNotMatch(JSON.stringify(failure),/secret/);
  }
});

test('only the Socket.IO polling endpoint is promoted from ordinary XHR',()=>{
  for(const statusCode of [404,500]) {
    const failure=responseFailure({url:polling,statusCode,tabId:2,type:'xmlhttprequest'});
    assert.equal(failure.host,'realtime.example.test');
    assert.equal(failure.resourceType,'socketio');
    assert.equal(failure.status,statusCode);
    assert.doesNotMatch(JSON.stringify(failure),/private/);
  }
  for(const url of [
    'https://realtime.example.test/socket.io/?EIO=4&transport=websocket',
    'https://realtime.example.test/api/socket.io/?transport=polling',
    'https://realtime.example.test/api-missing?transport=polling'
  ]) assert.equal(responseFailure({url,statusCode:500,tabId:2,type:'xmlhttprequest'}),null);
});

test('generic failures are accepted only for WebSocket handshakes',()=>{
  for(const error of ['net::ERR_FAILED','net::ERR_WEBSOCKET_CONNECTION_FAILED']) {
    const failure=failureOf({url:socket,type:'websocket',tabId:4,error});
    assert.equal(failure.resourceType,'websocket');
    assert.equal(failure.host,'socket.example.test');
  }
  assert.equal(failureOf({url:'https://example.test/app.js',type:'script',tabId:4,error:'net::ERR_FAILED'}),null);
});

test('network errors preserve protocol labels and pending metadata without query secrets',()=>{
  for(const [url,type,expected] of [[socket,'websocket','websocket'],[polling,'xmlhttprequest','socketio']]) {
    const failure=failureOf({url,type,tabId:3,error:'net::ERR_CONNECTION_REFUSED'});
    assert.equal(failure.resourceType,expected);
    assert.equal(failure.code,'ERR_CONNECTION_REFUSED');
    assert.equal(failure.url.includes('?'),false);
    const pending=requestInfo(url,type);
    assert.equal(pending.resourceType,expected);
    assert.doesNotMatch(JSON.stringify(pending),/secret|private|EIO/);
  }
  assert.equal(requestInfo('https://api.example.test/v1','xmlhttprequest').resourceType,undefined);
});
