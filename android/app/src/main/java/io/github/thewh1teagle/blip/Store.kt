package io.github.thewh1teagle.blip

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import java.io.File

class Pairing(val room: String, val relay: String, val name: String, private val session: ByteArray, private val pairToken: ByteArray?, val replaced: Boolean) {
    /** The session keys. They protect everything except the `paired` message. */
    val keys by lazy { Protocol.Keys.decode(Keys.unwrap(session)) }

    /** The token from the QR. Null once the relay has accepted the session token. */
    val pairingToken by lazy { pairToken?.let { Protocol.b64(Keys.unwrap(it)) } }

    /** The computer has our keys, and we have proof of it. */
    val complete get() = pairToken == null
}

enum class Status { Open, Info, Answered, Expired, Cancelled }
enum class Delivery { Waiting, Sent, Delivered, Failed }

class Message(
    val row: Int, // also the id of its notification
    val room: String,
    val id: String,
    val exp: Long,
    val plain: ByteArray,
    val received: Long,
    val status: Status,
    val delivery: Delivery,
    val answer: String?,
    val computer: String,
) {
    val ask: Ask by lazy { (Incoming.parse(plain) as Incoming.Question).ask }
    val canAnswer get() = status == Status.Open && exp > System.currentTimeMillis()
}

/** A frame that waits until the relay says ok. [file] is a sealed recording that has to be uploaded first. */
class Outgoing(val id: String, val exp: Long, val body: String, val blob: String? = null, val file: File? = null)

class Store(private val context: Context) : SQLiteOpenHelper(context, "blip.db", null, 1) {
    /** Changes whenever something in here does. */
    val revision = MutableStateFlow(0)
    private fun changed() = revision.update { it + 1 }

    override fun onConfigure(db: SQLiteDatabase) {
        db.enableWriteAheadLogging()
    }

    override fun onOpen(db: SQLiteDatabase) {
        db.rawQuery("PRAGMA synchronous=FULL", null).use { it.moveToFirst() } // an acked message must survive a dead battery
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE pairing (room TEXT PRIMARY KEY, relay TEXT NOT NULL, name TEXT NOT NULL, session BLOB NOT NULL, pair_token BLOB, replaced INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)")
        // Every id that arrived stays until `forget`, also when its content is gone (status NULL).
        db.execSQL(
            """CREATE TABLE msg (n INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, id TEXT NOT NULL, exp INTEGER NOT NULL, forget INTEGER NOT NULL,
               plain BLOB, received INTEGER NOT NULL, status TEXT, delivery TEXT NOT NULL DEFAULT 'Waiting', answer TEXT, answer_id TEXT,
               UNIQUE (room, id))""",
        )
        db.execSQL("CREATE TABLE out (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, room TEXT NOT NULL, exp INTEGER NOT NULL, body TEXT NOT NULL, blob TEXT, file TEXT)")
    }

    override fun onUpgrade(db: SQLiteDatabase, from: Int, to: Int) = Unit

    // Pairings

    fun pairings(): List<Pairing> = readableDatabase.rawQuery("SELECT * FROM pairing ORDER BY created", null).list {
        Pairing(string("room"), string("relay"), string("name"), getBlob(col("session")), getBlob(col("pair_token")), int("replaced") == 1)
    }

    fun pairing(room: String) = pairings().find { it.room == room }

    /** Saves the pairing together with the frame that tells the computer about it. */
    fun addPairing(link: PairingLink, session: Protocol.Keys, pairingToken: String, first: Outgoing) {
        writableDatabase.transaction {
            insertOrThrow("pairing", null, ContentValues().apply {
                put("room", link.room); put("relay", link.relay); put("name", link.name)
                put("session", Keys.wrap(session.encode())); put("pair_token", Keys.wrap(Protocol.unb64(pairingToken)))
                put("created", System.currentTimeMillis())
            })
            insertOut(link.room, first)
        }
        changed()
    }

    fun setReplaced(room: String, replaced: Boolean) {
        writableDatabase.execSQL("UPDATE pairing SET replaced = ? WHERE room = ?", arrayOf<Any>(if (replaced) 1 else 0, room))
        changed()
    }

    /** The relay accepted the session token. A `paired` frame that still waits would be useless now. */
    fun setComplete(room: String) {
        writableDatabase.transaction {
            execSQL("UPDATE pairing SET pair_token = NULL WHERE room = ?", arrayOf(room))
            delete("out", "room = ?", arrayOf(room))
        }
        changed()
    }

    fun removePairing(room: String) {
        outgoing(room).forEach { it.file?.delete() }
        writableDatabase.transaction {
            for (table in listOf("pairing", "msg", "out")) delete(table, "room = ?", arrayOf(room))
        }
        files(room).deleteRecursively()
        changed()
    }

    // Messages

    fun seen(room: String, id: String) =
        readableDatabase.rawQuery("SELECT 1 FROM msg WHERE room = ? AND id = ?", arrayOf(room, id)).use { it.moveToFirst() }

    /** Once this returns, the message is on the disk and may be acked. */
    fun addQuestion(room: String, id: String, exp: Long, plain: ByteArray, ask: Ask): Message {
        insertMessage(room, id, exp, ask.ts, plain, if (ask.isQuestion) Status.Open else Status.Info)
        changed()
        return message(room, id)!!
    }

    /** Returns the cancelled message, or null if it was not open. */
    fun cancel(room: String, id: String, exp: Long, req: String): Message? {
        insertMessage(room, id, exp, null, null, null)
        writableDatabase.execSQL("UPDATE msg SET status = 'Cancelled' WHERE room = ? AND id = ? AND status IN ('Open', 'Info')", arrayOf(room, req))
        changed()
        return message(room, req)?.takeIf { it.status == Status.Cancelled }
    }

    private fun insertMessage(room: String, id: String, exp: Long, ts: Long?, plain: ByteArray?, status: Status?) {
        val now = System.currentTimeMillis()
        writableDatabase.insertOrThrow("msg", null, ContentValues().apply {
            put("room", room); put("id", id); put("exp", exp); put("plain", plain); put("received", now); put("status", status?.name)
            // Longer than the deadline: the relay names it, and must not be able to show an old question again.
            put("forget", maxOf(exp, ts ?: now, now) + Protocol.MAX_AGE + Protocol.DAY)
        })
    }

    fun message(room: String, id: String) = messages("m.room = ? AND m.id = ?", room, id).firstOrNull()
    fun recent(limit: Int) = messages("1", limit = limit)
    fun active() = messages("m.status IN ('Open', 'Info')")
    fun byAnswer(answerId: String) = messages("m.answer_id = ?", answerId).firstOrNull()

    private fun messages(where: String, vararg args: String, limit: Int = 500): List<Message> = readableDatabase.rawQuery(
        "SELECT m.*, p.name AS computer FROM msg m JOIN pairing p ON p.room = m.room WHERE m.status IS NOT NULL AND $where ORDER BY m.n DESC LIMIT $limit", args,
    ).list {
        Message(
            int("n"), string("room"), string("id"), getLong(col("exp")), getBlob(col("plain")), getLong(col("received")),
            Status.valueOf(string("status")), Delivery.valueOf(string("delivery")), getString(col("answer")), string("computer"),
        )
    }

    /** Closes the questions whose deadline has passed, and returns them. */
    fun expire(now: Long): List<Message> {
        val late = messages("m.status = 'Open' AND m.exp <= ?", "$now")
        if (late.isEmpty()) return late
        for (m in late) writableDatabase.execSQL("UPDATE msg SET status = 'Expired' WHERE n = ? AND status = 'Open'", arrayOf(m.row))
        changed()
        return late.mapNotNull { message(it.room, it.id) }
    }

    fun hasOpenQuestion() = (nextDeadline() ?: 0) > 0

    fun nextDeadline(): Long? =
        readableDatabase.rawQuery("SELECT min(exp) FROM msg WHERE status = 'Open'", null).use { if (it.moveToFirst() && !it.isNull(0)) it.getLong(0) else null }

    /** Closes the question and queues its answer in one step, so there is exactly one answer or none. */
    fun answer(m: Message, summary: String, out: Outgoing): Boolean {
        var done = false
        writableDatabase.transaction {
            val values = ContentValues().apply { put("status", Status.Answered.name); put("answer", summary); put("answer_id", out.id) }
            done = update("msg", values, "n = ? AND status = 'Open' AND exp > ?", arrayOf("${m.row}", "${System.currentTimeMillis()}")) == 1
            if (done) insertOut(m.room, out)
        }
        changed()
        return done
    }

    fun setDelivery(answerId: String, delivery: Delivery) {
        writableDatabase.execSQL("UPDATE msg SET delivery = ? WHERE answer_id = ? AND delivery != 'Delivered'", arrayOf(delivery.name, answerId))
        changed()
    }

    fun clearHistory() {
        forgetContent(messages("m.status != 'Open'"))
        changed()
    }

    fun clean(now: Long) {
        forgetContent(messages("m.status != 'Open' AND m.received < ?", "${now - 30 * Protocol.DAY}"))
        writableDatabase.execSQL("DELETE FROM msg WHERE status IS NULL AND forget < ?", arrayOf(now))
    }

    private fun forgetContent(old: List<Message>) = old.forEach { m ->
        (m.ask.images + m.ask.audio).forEach { file(m.room, it).delete() }
        writableDatabase.execSQL("UPDATE msg SET plain = NULL, answer = NULL, status = NULL WHERE n = ?", arrayOf(m.row))
    }

    // Frames that wait for the relay

    private fun SQLiteDatabase.insertOut(room: String, o: Outgoing) {
        insertOrThrow("out", null, ContentValues().apply {
            put("id", o.id); put("room", room); put("exp", o.exp); put("body", o.body); put("blob", o.blob); put("file", o.file?.path)
        })
    }

    fun outgoing(room: String): List<Outgoing> = readableDatabase.rawQuery("SELECT * FROM out WHERE room = ? ORDER BY n", arrayOf(room)).list {
        Outgoing(string("id"), getLong(col("exp")), string("body"), getString(col("blob")), getString(col("file"))?.let(::File))
    }

    /** The relay has it, or will never take it. */
    fun removeOutgoing(room: String, id: String, delivery: Delivery) {
        outgoing(room).find { it.id == id }?.file?.delete()
        writableDatabase.delete("out", "id = ? AND room = ?", arrayOf(id, room))
        setDelivery(id, delivery)
    }

    // Files

    private fun files(room: String) = File(context.filesDir, "files/$room")
    fun file(room: String, ref: FileRef) = File(files(room).apply { mkdirs() }, ref.blob)
}

private inline fun SQLiteDatabase.transaction(block: SQLiteDatabase.() -> Unit) {
    beginTransaction()
    try {
        block()
        setTransactionSuccessful()
    } finally {
        endTransaction()
    }
}

private fun Cursor.col(name: String) = getColumnIndexOrThrow(name)
private fun Cursor.string(name: String): String = getString(col(name))
private fun Cursor.int(name: String) = getInt(col(name))
private inline fun <T> Cursor.list(read: Cursor.() -> T): List<T> = use { c -> buildList { while (c.moveToNext()) add(c.read()) } }
