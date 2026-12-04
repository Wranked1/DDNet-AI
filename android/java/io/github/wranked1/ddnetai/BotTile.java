package io.github.wranked1.ddnetai;

import android.content.Intent;
import android.os.Build;
import android.service.quicksettings.Tile;
import android.service.quicksettings.TileService;

// THE QUICK SETTINGS TILE: the bot started and stopped from the phone's shade, without opening the app. Lit while the bot's
// thread is there (BotService.playing); a tap does what the app's start and the notification's "Stop" do, through the same
// service. The player adds the tile to the shade once (Android's "edit tiles"); the app asks for nothing.
public class BotTile extends TileService {
    @Override
    public void onStartListening() {
        show(BotService.playing);
    }

    @Override
    public void onClick() {
        boolean on = !BotService.playing;
        Intent svc = new Intent(this, BotService.class);
        try {
            if (!on) startService(svc.setAction(BotService.STOP));
            else {
                BotService.stoppedByUser = false;
                BotService.ended = false;
                if (Build.VERSION.SDK_INT >= 26) startForegroundService(svc);
                else startService(svc);
            }
        } catch (RuntimeException e) {
            // (Android did not let the service start from here: the tile stays as it was, and the app itself starts the bot)
            return;
        }
        show(on);
    }

    private void show(boolean on) {
        Tile t = getQsTile();
        if (t == null) return;
        t.setState(on ? Tile.STATE_ACTIVE : Tile.STATE_INACTIVE);
        t.setLabel(getString(R.string.app_name));
        if (Build.VERSION.SDK_INT >= 29) t.setSubtitle(getString(on ? R.string.tile_on : R.string.tile_off));
        t.updateTile();
    }
}
